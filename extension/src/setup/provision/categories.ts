import { EXTENSION_KEY } from '@/config';
import type { CtApi, OriginEntry, Permissions } from 'ct-utils';
import { authIdOf, CATEGORY_NAMES, changesFor, dataIdsOf, rowsFor, type CategoryName, type RightIds } from '../rights';
import type { SetupContext } from '../facts';
import { withRightsRetry } from './retry';

/** A category the four of the current layout don't include (an outdated installation's marker): its name and shorty. */
export interface ExtraCategory {
    readonly name: string;
    readonly shorty: string;
}

/** The shorty ChurchTools shows next to each category's name. The extension finds categories by name, never by shorty. */
const SHORTIES: Record<CategoryName, string> = { settings: 'sett', access: 'acc', encryptionSettings: 'eSett', passwordStore: 'pwdSt' };

/** The old layout's marker category (Task 8 moves it into the migration's folder). */
export const SETUP_COMPLETED: ExtraCategory = { name: 'setupCompleted', shorty: 'setC' };

/**
 * An own grant (not just `superAdmin`, which gives none of the module's rights) of a list right that covers `wanted`:
 * every ID, or `-1` (all, current and future).
 */
function holdsOwn(entry: OriginEntry | undefined, wanted: number[]): boolean {
    const value = entry?.effectiveValue;
    if (!entry || !entry.originTypes.some((t) => t !== 'superAdmin') || !Array.isArray(value)) return false;
    return value.includes(-1) || wanted.every((id) => value.includes(id));
}

/**
 * Lets the operator see every category of the module, also those an interrupted run left that they couldn't see:
 * `view custom category` with `-1` (all, current and future), one bulk call, read back from the operator's own grants. Without it a resume would
 * create hidden categories a second time.
 */
export async function seeAllCategories(ct: CtApi): Promise<void> {
    const operatorId = (await ct.whoami()).id;
    const authId = authIdOf({ module: EXTENSION_KEY, key: 'view custom category' }, await ct.permissionDefinitions());
    await ct.applyPermissions([{ domainType: 'person', domainId: operatorId, operation: 'save', authId, dataId: [-1] }]);
    await withRightsRetry(
        async () => {
            // The origins list shows -1 as the IDs of the current categories, so only the direct grant proves it.
            const row = (await ct.domainPermissions('person', operatorId)).find((r) => r.authId === authId);
            if (!row?.dataId?.includes(-1)) throw new OperatorRightsNotEffectiveError(['view custom category']);
        },
        undefined,
        (error) => error instanceof OperatorRightsNotEffectiveError,
    );
}

/**
 * Creates the missing ones of the four categories (wizard spec 5, step 3) and of `extra` (categories the four don't
 * include, e.g. an outdated installation's marker), and returns the IDs of all of them (`extraIds` by name; extra ones
 * never appear in `created`). The operator (the current person) first gets `view custom category` on all categories,
 * so the list shows every existing one; then it lists, and again right before each create, so a category that appeared
 * meanwhile (a second tab, an interrupted earlier run) is reused and never created twice. One path for all of them.
 * An extra name that is one of the four or given twice throws before any ChurchTools call. Needs `create custom
 * category`; the 403 is the caller's.
 */
export async function ensureCategories(
    ct: CtApi,
    moduleId: number,
    extra: readonly ExtraCategory[] = [],
): Promise<{
    ids: Record<CategoryName, number>;
    created: CategoryName[];
    extraIds: Record<string, number>;
}> {
    const taken = new Set<string>(CATEGORY_NAMES);
    for (const { name } of extra) {
        if (taken.has(name)) throw new Error(`extra category ${name} is not allowed`);
        taken.add(name);
    }
    await seeAllCategories(ct);
    const wanted = [...CATEGORY_NAMES.map((name) => ({ name, shorty: SHORTIES[name] })), ...extra];
    const found = new Map<string, number>();
    const created: CategoryName[] = [];
    let known = await ct.categories(moduleId);
    for (const { name, shorty } of wanted) {
        let id = known.find((c) => c.name === name)?.id;
        if (id === undefined) {
            known = await ct.categories(moduleId);
            id = known.find((c) => c.name === name)?.id;
        }
        if (id === undefined) {
            id = (await ct.createCategory(moduleId, { name, shorty })).id;
            if (isCategoryName(name)) created.push(name);
        }
        found.set(name, id);
    }
    const ids = Object.fromEntries(CATEGORY_NAMES.map((name) => [name, found.get(name)!])) as Record<CategoryName, number>;
    return {
        ids,
        created,
        extraIds: Object.fromEntries(extra.map(({ name }) => [name, found.get(name)!])),
    };
}

function isCategoryName(name: string): name is CategoryName {
    return (CATEGORY_NAMES as readonly string[]).includes(name);
}

/** O1 did not become effective: the operator can't read or write the categories they just created. Names the rights, no secrets. */
export class OperatorRightsNotEffectiveError extends Error {
    missing: string[];
    constructor(missing: string[]) {
        super(`The operator's rights are not effective after granting them: ${missing.join(', ')}`);
        this.name = 'OperatorRightsNotEffectiveError';
        this.missing = missing;
    }
}

/** The O1 rows whose categories the operator doesn't hold through an own grant (see `holdsOwn`). */
async function missingRights(ct: CtApi, operatorId: number, ids: RightIds): Promise<string[]> {
    const origins = await ct.permissionOrigins(operatorId);
    const missing: string[] = [];
    for (const row of rowsFor('operator')) {
        const wanted = dataIdsOf(row, ids) ?? [];
        if (!holdsOwn(origins.find((o) => o.authId === authIdOf(row, ids.catalog)), wanted)) missing.push(row.key);
    }
    return missing;
}

/**
 * Grants the operator O1 (the five rights on all four categories) with one bulk call, then reads the effective rights
 * back: ChurchTools answers 204 for a person or right it ignores, and caches rights for a few seconds. The read is
 * repeated with `withRightsRetry`'s waits; if O1 is still not effective, `OperatorRightsNotEffectiveError`.
 */
export async function grantOperator(ct: CtApi, operatorId: number, ids: RightIds): Promise<void> {
    await ct.applyPermissions(changesFor('operator', { kind: 'person', personId: operatorId }, ids));
    await withRightsRetry(
        async () => {
            const missing = await missingRights(ct, operatorId, ids);
            if (missing.length > 0) throw new OperatorRightsNotEffectiveError([...new Set(missing)]);
        },
        undefined,
        (error) => error instanceof OperatorRightsNotEffectiveError,
    );
}

/** The rights of `Permissions` that are lists of category IDs. */
export type CategoryRightKey = Exclude<keyof Permissions, 'view' | 'create custom category'>;

/**
 * Grants the operator `rights` on the categories `categoryIds` (a person right with those IDs), one bulk `save` that
 * only adds (never revokes), then reads the operator's own grants back (`permissionOrigins`, as `grantOperator`; a
 * grant of `-1`, all categories, covers every ID, which the effective ID list doesn't show, I4): ChurchTools answers
 * 204 for what it ignores and caches rights for a few seconds. Repeated with `withRightsRetry`'s waits; if a right is
 * still missing, `OperatorRightsNotEffectiveError` naming the rights, never a secret.
 */
export async function grantCategoryRights(ct: CtApi, operatorId: number, categoryIds: number[], rights: readonly CategoryRightKey[]): Promise<void> {
    if (categoryIds.length === 0 || rights.length === 0) return;
    const catalog = await ct.permissionDefinitions();
    const authId = (key: CategoryRightKey): number => authIdOf({ module: EXTENSION_KEY, key }, catalog);
    await ct.applyPermissions(rights.map((key) => ({ domainType: 'person' as const, domainId: operatorId, operation: 'save' as const, authId: authId(key), dataId: categoryIds })));
    await withRightsRetry(
        async () => {
            const origins = await ct.permissionOrigins(operatorId);
            const missing = rights.filter((key) => !holdsOwn(origins.find((o) => o.authId === authId(key)), categoryIds));
            if (missing.length > 0) throw new OperatorRightsNotEffectiveError([...missing]);
        },
        undefined,
        (error) => error instanceof OperatorRightsNotEffectiveError,
    );
}

const MARKER_RIGHTS = ['view custom data', 'create custom data'] as const;

/**
 * Migration step 4 (wizard spec 7): makes sure the old layout's marker `{"setupCompleted": true}` exists, so a migration
 * interrupted before step 10 is still seen as old (spec 6.3). The category comes from `ensureCategories` with its
 * extra categories (the one creation path, M3: created only if the list after the see-all grant lacks it, also
 * right before the create), and the value is written only if the category has none: never a second value. Needs
 * `create custom category` for a missing category; the 403 is the caller's.
 */
export async function ensureSetupCompletedMarker(ct: CtApi, moduleId: number): Promise<void> {
    const categoryId = (await ensureCategories(ct, moduleId, [SETUP_COMPLETED])).extraIds[SETUP_COMPLETED.name];
    if (categoryId === undefined) throw new Error('The category setupCompleted was not ensured');
    await grantCategoryRights(ct, (await ct.whoami()).id, [categoryId], MARKER_RIGHTS);
    const existing = await withRightsRetry(() => ct.values(moduleId, categoryId));
    if (existing.length === 0) await withRightsRetry(() => ct.createValue(moduleId, categoryId, JSON.stringify({ setupCompleted: true })));
}

/**
 * Migration step 10 (wizard spec 7): deletes the category `setupCompleted` with its value, which ends the old layout.
 * PRECONDITION (the caller's, not checked here): `backendUrl` is already stored in `settings`; deleting the marker
 * before would leave an instance that is neither old nor new. The operator is granted `delete custom category` on it
 * (one bulk `save`), the grant is read back with `withRightsRetry`, then the category is deleted. A category that is
 * already gone is a no-op (a resumed run).
 */
export async function deleteSetupCompleted(ct: CtApi, context: SetupContext, operatorId: number): Promise<void> {
    await seeAllCategories(ct);
    const id = (await ct.categories(context.moduleId)).find((c) => c.name === 'setupCompleted')?.id;
    if (id === undefined) return;
    await grantCategoryRights(ct, operatorId, [id], ['delete custom category']);
    await withRightsRetry(() => ct.deleteCategory(context.moduleId, id));
}
