import type { CtApi } from 'ct-utils';
import { EXTENSION_KEY } from '@/config';
import type { SetupContext } from '@/setup/facts';
import { ensureCategories, grantCategoryRights, seeAllCategories, type ExtraCategory } from '@/setup/provision/categories';
import { withRightsRetry } from '@/setup/provision/retry';
import { rightKey } from '@/setup/rights';

/** The old installation's (v0.0.0) marker category: while it exists, the layout is old. */
export const SETUP_COMPLETED: ExtraCategory & { readonly name: 'setupCompleted' } = { name: 'setupCompleted', shorty: 'setC' };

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
    const id = (await ct.categories(context.moduleId)).find((c) => c.name === SETUP_COMPLETED.name)?.id;
    if (id === undefined) return;
    await grantCategoryRights(ct, operatorId, [id], ['delete custom category']);
    await withRightsRetry(() => ct.deleteCategory(context.moduleId, id));
}

const SETUP_COMPLETED_RIGHTS = ['view custom data', 'create custom data', 'edit custom data', 'delete custom data'] as const;

/**
 * The data rights on `setupCompleted` for a restore, which O1 doesn't cover: `save` only adds (never revokes), one bulk
 * call, read back from the effective rights like the backup does. `edit custom data` only if the catalog has it.
 */
export async function grantSetupCompleted(ct: CtApi, operatorId: number, categoryId: number): Promise<void> {
    const catalog = await ct.permissionDefinitions();
    const rights = SETUP_COMPLETED_RIGHTS.filter((key) => catalog.has(rightKey({ module: EXTENSION_KEY, key })));
    await grantCategoryRights(ct, operatorId, [categoryId], rights);
}
