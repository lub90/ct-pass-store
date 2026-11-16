/**
 * Step 7 of the migration, „Rechte aufräumen“ (wizard spec 7): every assignment of a `ctpassstore` right, to a person,
 * a status or a group role, outside what the new installation needs. Preselected for removal: every write right and
 * every right on `encryptionSettings` or `passwordStore`; view rights are listed, not preselected.
 *
 * Never listed (controller ruling for M4; removing them would break the installation just set up): O1 and the rights
 * the operator granted themselves (`view`, `create custom category`, `view custom category` on -1, wizard spec 3.2 and
 * W3), S1–S3 of the new service user once it exists (resume case), and the table rows (3.2) of the roles of the users
 * and admins groups, which step 5 has just granted.
 *
 * Removal follows W24: a selection right becomes `replace` with what the domain holds now minus the removed IDs, read
 * fresh right before; only a flag is deleted. A `delete` of a whole assignment is never sent for a selection.
 */
import type { CtApi } from '@/ct/api';
import { CtForbiddenError, NotAuthenticatedError } from '@/ct/errors';
import type { DomainRight, Holder, PermissionChange } from '@/ct/types';
import { chunked, NotOperatorError, revokeChanges } from '../setup/group-change';
import { withRightsRetry } from '../setup/provision/retry';
import { authIdOf, CATEGORY_NAMES, dataIdsOf, rowsFor, type CategoryName, type RightHolder, type RightIds } from '../setup/rights';

const MODULE = 'ctpassstore';
/** The module's rights without a selection (`data_id` is forbidden for them, measured). */
const FLAGS: readonly string[] = ['view', 'create custom category'];
/** The module's view rights; every other right of the module counts as a write right. */
const VIEWS: readonly string[] = ['view', 'view custom category', 'view custom data'];
const PRESELECT_CATEGORIES: readonly CategoryName[] = ['encryptionSettings', 'passwordStore'];

export type CleanupDomainType = 'person' | 'status' | 'group_role';

export interface CleanupDomain {
    type: CleanupDomainType;
    id: number;
    /** The person's name, the status' name, or „group – role“; `#id` for a part that can't be read. */
    label: string;
}

/**
 * One selection of one right of one domain. Items are per (domain, right, selection), not per (domain, right): a
 * domain that holds a right on several categories can lose one of them and keep the others (Review Focus 5).
 */
export interface CleanupItem {
    domain: CleanupDomain;
    /** `"ctpassstore:<key>"`. */
    right: string;
    authId: number;
    /** The selected category ID (`-1` = all, current and future); `null` for a flag. */
    dataId: number | null;
    /** The affected categories of the four: all four for -1, `[]` for another category, `null` for a flag. */
    categories: CategoryName[] | null;
    preselected: boolean;
}

/** A person who holds a module right through an origin this step can't change (a group type role, the public user). */
export interface UnlistedHolder {
    personId: number;
    right: string;
    categories: CategoryName[] | null;
    originType: string;
}

export interface CleanupCandidates {
    items: CleanupItem[];
    unlisted: UnlistedHolder[];
}

/** What is never listed (see the module comment). */
export interface CleanupKeep {
    operatorId: number;
    /** The new service user, once step 8 created it (resume); `null` before. */
    serviceUserId: number | null;
    /** `access.groups`. */
    groups: { users: number; admins: number };
}

/** ChurchTools refused to list the holders or a domain's rights (403): the step says so and offers skipping. */
export class HoldersForbiddenError extends Error {
    readonly cause: unknown;
    constructor(cause: unknown) {
        super('The holders of the module’s rights could not be listed');
        this.name = 'HoldersForbiddenError';
        this.cause = cause;
    }
}

/** The removal didn't read back (ChurchTools answers 204 for changes without effect). */
export class CleanupNotEffectiveError extends Error {
    readonly domains: CleanupDomain[];
    constructor(domains: CleanupDomain[]) {
        super(`Rights cleanup not effective: ${domains.map((d) => `${d.type} ${d.id}`).join(', ')}`);
        this.name = 'CleanupNotEffectiveError';
        this.domains = domains;
    }
}

const TYPE_ORDER: readonly CleanupDomainType[] = ['person', 'status', 'group_role'];
const domainKey = (type: string, id: number) => `${type}:${id}`;
const keepKey = (type: string, id: number, authId: number, dataId: number | null) => `${type}:${id}:${authId}:${dataId ?? 'flag'}`;

function categoriesOf(dataId: number | null, ids: RightIds): CategoryName[] | null {
    if (dataId === null) return null;
    if (dataId === -1) return [...CATEGORY_NAMES];
    return CATEGORY_NAMES.filter((name) => ids.categories[name] === dataId);
}

const preselected = (key: string, categories: CategoryName[] | null) => !VIEWS.includes(key) || (categories ?? []).some((c) => PRESELECT_CATEGORIES.includes(c));

/** The table's module rows of a holder on one domain, as keep keys. */
function rowKeys(holder: RightHolder, type: CleanupDomainType, id: number, ids: RightIds): string[] {
    return rowsFor(holder)
        .filter((row) => row.module === MODULE)
        .flatMap((row) => {
            const authId = authIdOf(row, ids.catalog);
            const data = dataIdsOf(row, ids);
            return data === undefined ? [keepKey(type, id, authId, null)] : data.map((dataId) => keepKey(type, id, authId, dataId));
        });
}

async function rolesOf(ct: CtApi, groupId: number): Promise<number[]> {
    return (await ct.groupRoles(groupId)).map((r) => r.id);
}

async function keptKeys(ct: CtApi, ids: RightIds, keep: CleanupKeep): Promise<Set<string>> {
    const own = (key: string) => authIdOf({ module: MODULE, key }, ids.catalog);
    const kept = new Set<string>([
        ...rowKeys('operator', 'person', keep.operatorId, ids),
        // Spec 3.2: the operator keeps `view custom category` on -1; W3: `view` and `create custom category` are theirs.
        keepKey('person', keep.operatorId, own('view custom category'), -1),
        keepKey('person', keep.operatorId, own('view'), null),
        keepKey('person', keep.operatorId, own('create custom category'), null),
    ]);
    if (keep.serviceUserId !== null) rowKeys('serviceUser', 'person', keep.serviceUserId, ids).forEach((k) => kept.add(k));
    for (const holder of ['users', 'admins'] as const) {
        for (const roleId of await rolesOf(ct, keep.groups[holder])) rowKeys(holder, 'group_role', roleId, ids).forEach((k) => kept.add(k));
    }
    return kept;
}

/** Runs a read for a label; anything but an expired session becomes `fallback`. */
async function orFallback<T>(read: () => Promise<T>, fallback: T): Promise<T> {
    try {
        return await read();
    } catch (error) {
        if (error instanceof NotAuthenticatedError) throw error;
        return fallback;
    }
}

interface FoundDomain {
    type: CleanupDomainType;
    id: number;
    /** The group of a group role. */
    groupId?: number;
}

async function labelsOf(ct: CtApi, domains: FoundDomain[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    let statuses: Map<number, string> | undefined;
    const groups = new Map<number, { name: string; roles: Map<number, string> }>();
    for (const d of domains) {
        const fallback = `#${d.id}`;
        let label: string;
        if (d.type === 'person') label = (await orFallback(async () => (await ct.person(d.id)).name, '')) || fallback;
        else if (d.type === 'status') {
            statuses ??= await orFallback(async () => new Map((await ct.personMasterdata()).statuses.map((s) => [s.id, s.name])), new Map<number, string>());
            label = statuses.get(d.id) || fallback;
        } else {
            const groupId = d.groupId ?? 0;
            let group = groups.get(groupId);
            if (!group) {
                const name = (await orFallback(async () => (await ct.groupDetails(groupId)).name, '')) || `#${groupId}`;
                const roles = await orFallback(async () => new Map((await ct.groupRoles(groupId)).flatMap((r) => (r.name ? [[r.id, r.name] as const] : []))), new Map<number, string>());
                group = { name, roles };
                groups.set(groupId, group);
            }
            label = `${group.name} – ${group.roles.get(d.id) || fallback}`;
        }
        out.set(domainKey(d.type, d.id), label);
    }
    return out;
}

/** The module's rights of the catalog, with the data IDs to ask the holders for (`undefined` for a flag). */
function holderQueries(ids: RightIds, otherCategoryIds: readonly number[]): { right: string; authId: number; dataId: number | undefined }[] {
    const categoryIds = [...new Set([...CATEGORY_NAMES.map((name) => ids.categories[name]), ...otherCategoryIds])];
    return [...ids.catalog]
        .filter(([right]) => right.startsWith(`${MODULE}:`))
        .sort(([, a], [, b]) => a - b)
        .flatMap(([right, authId]): { right: string; authId: number; dataId: number | undefined }[] =>
            FLAGS.includes(right.slice(MODULE.length + 1)) ? [{ right, authId, dataId: undefined }] : categoryIds.map((dataId) => ({ right, authId, dataId })),
        );
}

const forbiddenAsHolders = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
        return await run();
    } catch (error) {
        if (error instanceof CtForbiddenError) throw new HoldersForbiddenError(error);
        throw error;
    }
};

/**
 * Lists every assignment of a module right (all rights of the module's catalog) that isn't kept, sorted by domain
 * (persons, statuses, group roles), right and selection. Holders are found per right and category (the four, plus
 * `otherCategoryIds`, e.g. the old `setupCompleted`); each domain's own rights are then read directly. A 403 anywhere
 * in the listing is `HoldersForbiddenError`; a label that can't be read is `#id`.
 */
export async function cleanupCandidates(ct: CtApi, ids: RightIds, keep: CleanupKeep, otherCategoryIds: readonly number[] = []): Promise<CleanupCandidates> {
    return forbiddenAsHolders(async () => {
        const domains = new Map<string, FoundDomain>();
        const unlisted = new Map<string, UnlistedHolder>();
        const noteUnlisted = (holder: Holder, right: string, dataId: number | undefined, originType: string) => {
            const key = `${holder.personId}:${right}:${originType}`;
            const categories = categoriesOf(dataId ?? null, ids);
            const before = unlisted.get(key);
            if (!before) unlisted.set(key, { personId: holder.personId, right, categories, originType });
            else if (before.categories && categories) before.categories = CATEGORY_NAMES.filter((c) => before.categories!.includes(c) || categories.includes(c));
        };
        for (const { right, authId, dataId } of holderQueries(ids, otherCategoryIds)) {
            for (const holder of await ct.permissionHolders(authId, dataId)) {
                // A layer that didn't name the domains: every origin but superAdmin is unlisted, never dropped.
                const sources = holder.sources ?? holder.originTypes.map((originType) => ({ domainType: 'other' as const, originType }));
                for (const source of sources) {
                    if (source.domainType === 'other') {
                        // Measured: the `superAdmin` origin alone gives none of the module's rights.
                        if (source.originType !== 'superAdmin') noteUnlisted(holder, right, dataId, source.originType);
                        continue;
                    }
                    const found: FoundDomain = { type: source.domainType, id: source.domainId, ...(source.domainType === 'group_role' ? { groupId: source.groupId } : {}) };
                    domains.set(domainKey(found.type, found.id), found);
                }
            }
        }
        const kept = await keptKeys(ct, ids, keep);
        const names = new Map([...ids.catalog].filter(([right]) => right.startsWith(`${MODULE}:`)).map(([right, authId]) => [authId, right]));
        const sorted = [...domains.values()].sort((a, b) => TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type) || a.id - b.id);
        const raw: Omit<CleanupItem, 'domain'>[][] = [];
        for (const d of sorted) {
            const rights = (await ct.domainPermissions(d.type, d.id)).filter((r) => names.has(r.authId)).sort((a, b) => a.authId - b.authId);
            raw.push(
                rights.flatMap((r) =>
                    (r.dataId === null ? [null] : [...r.dataId].sort((a, b) => a - b))
                        .filter((dataId) => !kept.has(keepKey(d.type, d.id, r.authId, dataId)))
                        .map((dataId) => {
                            const right = names.get(r.authId)!;
                            const categories = categoriesOf(dataId, ids);
                            return { right, authId: r.authId, dataId, categories, preselected: preselected(right.slice(MODULE.length + 1), categories) };
                        }),
                ),
            );
        }
        const listed = sorted.filter((_, i) => raw[i]!.length > 0);
        const labels = await labelsOf(ct, listed);
        const items = sorted.flatMap((d, i) => raw[i]!.map((item) => ({ domain: { type: d.type, id: d.id, label: labels.get(domainKey(d.type, d.id))! }, ...item })));
        return { items, unlisted: [...unlisted.values()] };
    });
}

/** What the domain holds after removing `removed` (flags by authId, selections by authId and ID). */
function expectedAfter(current: DomainRight[], removed: CleanupItem[]): DomainRight[] {
    return current.flatMap((r) => {
        const mine = removed.filter((i) => i.authId === r.authId);
        if (mine.length === 0) return [r];
        if (r.dataId === null) return mine.some((i) => i.dataId === null) ? [] : [r];
        const rest = r.dataId.filter((id) => !mine.some((i) => i.dataId === id));
        return rest.length > 0 ? [{ authId: r.authId, dataId: rest }] : [];
    });
}

const normalised = (rights: DomainRight[]) =>
    JSON.stringify([...rights].sort((a, b) => a.authId - b.authId).map((r) => [r.authId, r.dataId === null ? null : [...new Set(r.dataId)].sort((a, b) => a - b)]));

class ReadBackPending extends Error {}

/**
 * Removes the selected items, domain by domain: the operator check (`recheck`, wizard spec 3.1 rule 5), then the
 * domain's rights read fresh, then `revokeChanges` (W24: `replace` with current minus removed, `delete` only for a
 * flag) in chunks of 100, then a read-back until the removed rights are gone and every other right of the domain is
 * unchanged (`CleanupNotEffectiveError` after the last retry). A failed check stops with `NotOperatorError` before
 * that domain's write; the domains before it are done.
 */
export async function applyCleanup(ct: CtApi, items: CleanupItem[], recheck: () => Promise<boolean>): Promise<void> {
    const byDomain = new Map<string, CleanupItem[]>();
    for (const item of items) {
        const key = domainKey(item.domain.type, item.domain.id);
        byDomain.set(key, [...(byDomain.get(key) ?? []), item]);
    }
    for (const selected of byDomain.values()) {
        const { type, id } = selected[0]!.domain;
        if (!(await recheck())) throw new NotOperatorError();
        const current = await ct.domainPermissions(type, id);
        const table = new Map<number, PermissionChange>();
        for (const item of selected) {
            // A flag is deleted only while the domain holds it as a flag: never a whole assignment with selections.
            if (item.dataId === null && current.find((r) => r.authId === item.authId)?.dataId !== null) continue;
            const before = table.get(item.authId);
            const dataId = item.dataId === null ? undefined : [...(before?.dataId ?? []), item.dataId];
            // A flag item and a selection item on the same right can't both be true of one domain; the flag wins.
            if (before && before.dataId === undefined) continue;
            table.set(item.authId, { domainType: type, domainId: id, operation: 'delete', authId: item.authId, ...(dataId === undefined ? {} : { dataId }) });
        }
        const changes = revokeChanges([...table.values()], new Map([[id, current]]));
        if (changes.length === 0) continue;
        for (const part of chunked(changes)) await withRightsRetry(() => ct.applyPermissions(part));
        const expected = normalised(expectedAfter(current, selected));
        try {
            await withRightsRetry(
                async () => {
                    if (normalised(await ct.domainPermissions(type, id)) !== expected) throw new ReadBackPending();
                },
                undefined,
                (e) => e instanceof ReadBackPending,
            );
        } catch (error) {
            if (error instanceof ReadBackPending) throw new CleanupNotEffectiveError([selected[0]!.domain]);
            throw error;
        }
    }
}

