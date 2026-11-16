import { bareUrl, isUsableRevision, SCHEMA_VERSION } from '@/model/schemas';
import { asNewValue, type NewValueProblem } from '@/store/new-value';
import { VALUE_LIMIT } from '@/store/repository';
import { collapseIdentical, SINGLE, type BackupCategory, type BackupLayout, type ParsedBackup } from './format';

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
}

const ALL: readonly BackupCategory[] = ['settings', 'access', 'encryptionSettings', 'passwordStore', 'setupCompleted'];
const ORDER: Record<BackupLayout, readonly BackupCategory[]> = {
    v2: ['encryptionSettings', 'passwordStore', 'access', 'settings'],
    old: ['encryptionSettings', 'passwordStore', 'setupCompleted', 'settings'],
};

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

export function planRestore(file: ParsedBackup, current: CurrentState): RestorePlan {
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
    for (const category of ORDER[file.layout]) {
        const values = inFile(category);
        const planned = values !== undefined || (pair && (category === 'encryptionSettings' || category === 'passwordStore'));
        if (planned) writes.push({ category, deleteCount: now(category).length, values: values ?? [] });
    }
    if (file.layout === 'v2' && now('setupCompleted').length > 0) {
        writes.push({ category: 'setupCompleted', deleteCount: now('setupCompleted').length, values: [] });
    }

    if (file.layout === 'old' && now('access').length > 0) {
        writes.push({ category: 'access', deleteCount: now('access').length, values: [] });
    }

    // What each category gets: the values of its write step (also an empty one: the pair rule, or a delete-only step),
    // `null` only when no step touches it.
    const comparison: CategoryComparison[] = [];
    for (const category of ALL) {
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

    const fileInstance = hostnameOf(file.instance);
    const currentInstance = hostnameOf(current.instance);
    return {
        comparison,
        otherInstance: fileInstance !== currentInstance,
        fileInstance,
        currentInstance,
        needsTypedHost: ALL.some((c) => now(c).length > 0),
        backendUrlChange,
        keyChange,
        converted,
        // A refused file writes nothing, not even a deletion.
        writes: refusal === null ? writes : [],
        layout: file.layout,
        refusal,
    };
}
