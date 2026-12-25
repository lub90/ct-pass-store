import { describeEntry } from '@/admin/machine-clients';
import { rsaKeyFingerprint } from '@/crypto/fingerprint';
import { type PendingGroupChange, bareUrl, isUsableRevision, SCHEMA_VERSION } from '@/model/schemas';
import { asNewValue, type NewValueProblem } from '@/store/new-value';
import { VALUE_LIMIT } from '@/store/repository';
import { collapseIdentical, SINGLE, type BackupCategory, type BackupLayout, type ParsedBackup } from './format';
import type { OutdatedBackup } from './outdated';

/** What the instance holds now: the parsed values per category, and the categories that don't exist (yet). */
export interface CurrentState {
    /** The instance's host, or a URL of it. */
    instance: string;
    categories: Partial<Record<BackupCategory, unknown[]>>;
    missingCategories: BackupCategory[];
}

export interface CategoryComparison {
    category: BackupCategory;
    /** Values stored now (0 if the category is missing). */
    current: number;
    /** Values the restore writes (`0`: the category is emptied); `null`: no write step touches it, it stays untouched. */
    file: number | null;
}

export interface WriteStep {
    category: BackupCategory;
    /** Number of current values that are deleted first. */
    deleteCount: number;
    values: unknown[];
    /**
     * The outdated installation's marker into a layout-2 instance: the whole category is deleted with its values
     * (the support's `deleteMarker`), not only the values, since the category alone keeps the layout old.
     */
    deleteCategory?: true;
}

/**
 * Why the file is not restored, found before any write: a layout-2 `settings` or `access` value the store would refuse
 * as a new value (`NewValueProblem`), one whose revision leaves no room to raise it, or one that the raised revision
 * makes larger than `VALUE_LIMIT`.
 */
export interface RestoreRefusal {
    category: 'settings' | 'access';
    problem: NewValueProblem | { key: 'revision' } | { key: 'too-large' };
}

/** A machine client as the confirmation shows it (unchecked data: shown as plain text, isolated). */
export interface ShownClient {
    id: string;
    /** Cut to 60 characters (`describeEntry`). */
    name?: string;
    /** A ChurchTools person ID. */
    createdBy?: number;
    canRead: boolean;
    /** One per stored key: its fingerprint, or `null` if it isn't a valid key. */
    fingerprints: (string | null)[];
}

/**
 * What a layout-2 restore changes in `access`: the groups that get the module's rights, the service user, and the
 * machine clients the backend enables, each from the file against the current value. `current: null`: not there now.
 */
export interface AccessChange {
    /** No single current value (missing, after a reinstall, or several different ones): everything is new. */
    noCurrent: boolean;
    groups: { role: 'users' | 'admins'; file: number | null; current: number | null; differs: boolean }[];
    serviceUser: { file: number | null; current: number | null; differs: boolean };
    /** Open group changes (spec 16.5): the one the file brings, and those stored now (in any value) that go. */
    pending: { brought: PendingGroupChange | null; dropped: PendingGroupChange[] };
    /** By id: in the file only, now only, in both but not the same (the file's version shown); the rest counted. */
    clients: { added: ShownClient[]; removed: ShownClient[]; changed: ShownClient[]; unchanged: number };
}

/** A public key as shown: its fingerprint (`rsaKeyFingerprint`), none, or one that isn't a valid key. */
export type KeyShown = { state: 'none' } | { state: 'invalid' } | { state: 'ok'; fingerprint: string };

export interface RestorePlan {
    /** Not `null`: the file is refused, `writes` is empty. */
    refusal: RestoreRefusal | null;
    comparison: CategoryComparison[];
    otherInstance: boolean;
    /** Hosts (lower case) for the warning text. */
    fileInstance: string;
    currentInstance: string;
    needsTypedHost: boolean;
    backendUrlChange: { from: string | null; to: string | null } | null;
    /** `unreadable`: stored password entries that the restored key can't decrypt. */
    keyChange: { unreadable: number } | null;
    converted: { category: BackupCategory; fromSchema: number }[];
    writes: WriteStep[];
    layout: BackupLayout;
    /** A layout-2 file with `access` (not refused): what changes there; else `null`. */
    accessChange: AccessChange | null;
    /** A layout-2 file without `access`: no group rights are checked or granted after the restore. */
    accessMissing: boolean;
    /** The restore writes `encryptionSettings` (any layout): the key fingerprints of the file and now. */
    keyFingerprints: { file: KeyShown; current: KeyShown; differs: boolean } | null;
    /**
     * A layout-2 file into an instance with the outdated installation's marker category (`setupCompleted`, known only
     * through the support) whose restored `settings` hold no `backendUrl`: the category stays (deleting it needs
     * `backendUrl` stored first), so the instance stays `outdated-installation`; the page says so.
     */
    markerKept: boolean;
}

const CURRENT: readonly BackupCategory[] = ['settings', 'access', 'encryptionSettings', 'passwordStore'];
const V2_ORDER: readonly BackupCategory[] = ['encryptionSettings', 'passwordStore', 'access', 'settings'];

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const field = (value: unknown, key: string): unknown => (isRecord(value) && Object.hasOwn(value, key) ? value[key] : undefined);

function hostnameOf(instance: string): string {
    const text = instance.trim();
    try {
        return new URL(text.includes('://') ? text : `https://${text}`).hostname.toLowerCase();
    } catch {
        return text.toLowerCase();
    }
}

/**
 * The layout-2 `settings` or `access` values of the file as the store would write them over the current ones
 * (`asNewValue`; only a single current value counts as the stored one, with duplicates every value is new), each
 * with `revision` raised above the current ones and its own (as `resolveDuplicates`), so a page that read the
 * current value gets a conflict instead of overwriting the restored one. A current revision that isn't usable counts
 * as 0.
 */
function asRestored(category: 'settings' | 'access', values: unknown[], current: unknown[]): { values: unknown[] } | { refusal: RestoreRefusal } {
    const stored = current.length === 1 && isRecord(current[0]) ? current[0] : null;
    const revisionOf = (value: unknown): number => {
        const revision = field(value, 'revision');
        return isUsableRevision(revision) ? revision : 0;
    };
    const highest = Math.max(0, ...current.map(revisionOf));
    const out: unknown[] = [];
    for (const value of values) {
        if (!isRecord(value)) {
            out.push(value);
            continue;
        }
        const written = asNewValue(category, value, stored);
        if (!written.ok) return { refusal: { category, problem: written.problem } };
        const revision = Math.max(highest, revisionOf(value)) + 1;
        if (!isUsableRevision(revision)) return { refusal: { category, problem: { key: 'revision' } } };
        const restored = { ...written.value, revision };
        if (JSON.stringify(restored).length > VALUE_LIMIT) return { refusal: { category, problem: { key: 'too-large' } } };
        out.push(restored);
    }
    return { values: out };
}

const positiveId = (x: unknown): number | null => (typeof x === 'number' && Number.isSafeInteger(x) && x > 0 ? x : null);

/** Groups, service user and clients of an `access` value, read leniently (a current value may be invalid). */
function accessParts(value: unknown) {
    const groups = field(value, 'groups');
    const clients = field(value, 'machineClients');
    const byId = new Map<string, { shown: ShownClient; same: string }>();
    for (const raw of Array.isArray(clients) ? (clients as unknown[]) : []) {
        const id = field(raw, 'id');
        if (typeof id !== 'string' || byId.has(id)) continue;
        const keys = field(raw, 'publicKeys');
        const permissions = field(raw, 'permissions');
        const sorted = (x: unknown): unknown => (Array.isArray(x) ? [...(x as unknown[])].map(String).sort() : x);
        // What decides who reads with it: the name shown, the keys and the permissions.
        const same = JSON.stringify([field(raw, 'name'), sorted(keys), sorted(permissions)]);
        const { name, createdBy, canRead, fingerprints } = describeEntry(raw);
        byId.set(id, { shown: { id, ...(name === undefined ? {} : { name }), ...(createdBy === undefined ? {} : { createdBy }), canRead, fingerprints }, same });
    }
    return {
        group: (role: 'users' | 'admins'): number | null => positiveId(field(field(groups, role), 'groupId')),
        serviceUser: positiveId(field(field(value, 'serviceUser'), 'personId')),
        pending: pendingOf(field(value, 'pendingGroupChange')),
        clients: byId,
    };
}

function pendingOf(value: unknown): PendingGroupChange | null {
    const role = field(value, 'role');
    const oldGroupId = positiveId(field(value, 'oldGroupId'));
    if ((role !== 'users' && role !== 'admins') || oldGroupId === null) return null;
    return { role, oldGroupId, deleteOld: field(value, 'deleteOld') === true };
}

function accessChangeOf(written: unknown, current: unknown[]): AccessChange {
    const noCurrent = current.length !== 1 || !isRecord(current[0]);
    const file = accessParts(written);
    const now = accessParts(noCurrent ? undefined : current[0]);
    const pairOf = (f: number | null, c: number | null) => ({ file: f, current: c, differs: f !== c });
    const clients: AccessChange['clients'] = { added: [], removed: [], changed: [], unchanged: 0 };
    for (const [id, entry] of file.clients) {
        const there = now.clients.get(id);
        if (there === undefined) clients.added.push(entry.shown);
        else if (there.same !== entry.same) clients.changed.push(entry.shown);
        else clients.unchanged++;
    }
    for (const [id, entry] of now.clients) if (!file.clients.has(id)) clients.removed.push(entry.shown);
    const same = (a: PendingGroupChange | null, b: PendingGroupChange | null): boolean => JSON.stringify(a) === JSON.stringify(b);
    const dropped: PendingGroupChange[] = [];
    for (const { pending } of current.map(accessParts)) if (pending !== null && !same(pending, file.pending) && !dropped.some((d) => same(d, pending))) dropped.push(pending);
    return {
        noCurrent,
        groups: (['users', 'admins'] as const).map((role) => ({ role, ...pairOf(file.group(role), now.group(role)) })),
        serviceUser: pairOf(file.serviceUser, now.serviceUser),
        pending: { brought: same(file.pending, now.pending) ? null : file.pending, dropped },
        clients,
    };
}

function keyShown(value: unknown): KeyShown {
    if (value === undefined) return { state: 'none' };
    const key = field(value, 'publicKey');
    const fingerprint = typeof key === 'string' ? rsaKeyFingerprint(key) : null;
    return fingerprint === null ? { state: 'invalid' } : { state: 'ok', fingerprint };
}

/**
 * Plans the restore of `file` over `current`. Old files (`layout: 'old'`) and the outdated installation's marker are
 * planned only with the migration's support `outdated`: an old file without it throws (`readBackup` refused it
 * already), and without it a layout-2 restore neither reads, empties nor deletes a marker category.
 */
export function planRestore(file: ParsedBackup, current: CurrentState, outdated?: Pick<OutdatedBackup, 'order' | 'absent' | 'marker'>): RestorePlan {
    if (file.layout === 'old' && !outdated) throw new Error('old backup file without its support');
    const all: readonly BackupCategory[] = outdated ? [...CURRENT, outdated.marker.name] : CURRENT;
    const now = (c: BackupCategory): unknown[] => current.categories[c] ?? [];
    // What is stored now, identical duplicates as one value (as `readBackup` does for the file): what the new-value
    // rules compare with and `backendUrlChange.from` reads. Deletions still count every current value.
    const stored = (c: BackupCategory): unknown[] => (SINGLE.includes(c) ? collapseIdentical(now(c)) : now(c));
    let refusal: RestoreRefusal | null = null;
    const restored: Partial<Record<BackupCategory, unknown[]>> = { ...file.categories };
    if (file.layout === 'v2') {
        for (const category of ['settings', 'access'] as const) {
            const values = file.categories[category];
            if (values === undefined || refusal !== null) continue;
            const result = asRestored(category, values, stored(category));
            if ('refusal' in result) refusal = result.refusal;
            else restored[category] = result.values;
        }
    }
    const inFile = (c: BackupCategory): unknown[] | undefined => restored[c];

    const pair = inFile('encryptionSettings') !== undefined || inFile('passwordStore') !== undefined;
    const writes: WriteStep[] = [];
    for (const category of file.layout === 'old' && outdated ? outdated.order : V2_ORDER) {
        const values = inFile(category);
        const planned = values !== undefined || (pair && (category === 'encryptionSettings' || category === 'passwordStore'));
        if (planned) writes.push({ category, deleteCount: now(category).length, values: values ?? [] });
    }
    // A layout-2 file ends the old layout: the marker category goes, after `settings`, but only when the restored
    // `settings` hold `backendUrl` (`deleteMarker`'s precondition, as in the migration's support). Otherwise the category stays
    // (its values are emptied as before) and the instance stays `outdated-installation`.
    let markerKept = false;
    const marker = outdated?.marker.name;
    if (file.layout === 'v2' && marker !== undefined && current.categories[marker] !== undefined) {
        const deleteCount = now(marker).length;
        const restoredSettings = inFile('settings');
        if (restoredSettings !== undefined && (bareUrl(field(restoredSettings[0], 'backendUrl')) ?? '') !== '') {
            writes.push({ category: marker, deleteCount, values: [], deleteCategory: true });
        } else {
            markerKept = true;
            if (deleteCount > 0) writes.push({ category: marker, deleteCount, values: [] });
        }
    }

    // An old file holds none of the support's `absent` categories: what the instance has there is emptied, last.
    if (file.layout === 'old' && outdated) {
        for (const category of outdated.absent) if (now(category).length > 0) writes.push({ category, deleteCount: now(category).length, values: [] });
    }

    // What each category gets: the values of its write step (also an empty one: the pair rule, or a delete-only step),
    // `null` only when no step touches it.
    const comparison: CategoryComparison[] = [];
    for (const category of all) {
        const here = current.categories[category];
        const step = writes.find((w) => w.category === category);
        if (here === undefined && step === undefined) continue;
        comparison.push({ category, current: here?.length ?? 0, file: step ? step.values.length : null });
    }

    let backendUrlChange: RestorePlan['backendUrlChange'] = null;
    const fileSettings = inFile('settings');
    if (fileSettings !== undefined) {
        const from = bareUrl(field(stored('settings')[0], 'backendUrl'));
        const to = bareUrl(field(fileSettings[0], 'backendUrl'));
        if (from !== to) backendUrlChange = { from, to };
    }

    let keyChange: RestorePlan['keyChange'] = null;
    const fileKey = field(inFile('encryptionSettings')?.[0], 'publicKey');
    const currentKey = field(now('encryptionSettings')[0], 'publicKey');
    if (typeof fileKey === 'string' && typeof currentKey === 'string' && fileKey.trim() !== currentKey.trim()) {
        keyChange = { unreadable: now('passwordStore').length };
    }

    const converted: RestorePlan['converted'] = [];
    if (file.layout === 'v2') {
        for (const category of ['settings', 'access'] as const) {
            let lowest: number | null = null;
            for (const value of inFile(category) ?? []) {
                const schema = field(value, 'schema');
                if (typeof schema === 'number' && schema < SCHEMA_VERSION && (lowest === null || schema < lowest)) lowest = schema;
            }
            if (lowest !== null) converted.push({ category, fromSchema: lowest });
        }
    }

    const accessStep = writes.find((w) => w.category === 'access');
    const accessChange = refusal === null && file.layout === 'v2' && accessStep !== undefined && accessStep.values.length > 0 ? accessChangeOf(accessStep.values[0], stored('access')) : null;

    let keyFingerprints: RestorePlan['keyFingerprints'] = null;
    const keyStep = writes.find((w) => w.category === 'encryptionSettings');
    if (keyStep !== undefined) {
        const fromFile = keyShown(keyStep.values[0]);
        const now = keyShown(stored('encryptionSettings')[0]);
        const differs = fromFile.state !== now.state || (fromFile.state === 'ok' && now.state === 'ok' && fromFile.fingerprint !== now.fingerprint);
        keyFingerprints = { file: fromFile, current: now, differs };
    }

    const fileInstance = hostnameOf(file.instance);
    const currentInstance = hostnameOf(current.instance);
    return {
        comparison,
        otherInstance: fileInstance !== currentInstance,
        fileInstance,
        currentInstance,
        needsTypedHost: all.some((c) => now(c).length > 0),
        backendUrlChange,
        keyChange,
        converted,
        // A refused file writes nothing, not even a deletion.
        writes: refusal === null ? writes : [],
        layout: file.layout,
        refusal,
        accessChange,
        accessMissing: file.layout === 'v2' && file.categories.access === undefined,
        keyFingerprints,
        markerKept,
    };
}
