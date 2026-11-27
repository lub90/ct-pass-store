import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CtApi, Permissions } from 'ct-utils';
import { createFakeChurchTools } from 'ct-utils/testing';
import { OperatorRightsNotEffectiveError } from '@/setup/provision/categories';
import { deleteSetupCompleted, ensureSetupCompletedMarker } from './marker';

/** The old installation's (v0.0.0) marker category `setupCompleted`: created in migration step 4, deleted in step 10. */

const NO_RIGHTS: Permissions = {
    view: true,
    'create custom category': true,
    'view custom category': [],
    'edit custom category': [],
    'delete custom category': [],
    'view custom data': [],
    'create custom data': [],
    'edit custom data': [],
    'delete custom data': [],
};
const OPERATOR = 1;
const MODULE = 7;

/** An instance whose operator (super admin) has `view` and `create custom category` and sees the `existing` categories. */
function instance(existing: { id: number; name: string }[] = []) {
    return createFakeChurchTools({
        moduleKey: 'ctpassstore',
        moduleId: MODULE,
        currentPersonId: OPERATOR,
        persons: [{ id: OPERATOR, firstName: 'Olga', lastName: 'Operator' }],
        groups: [],
        categories: existing.map((c) => ({ ...c, shorty: c.name })),
        values: [],
        permissions: { ...NO_RIGHTS, 'view custom category': existing.map((c) => c.id) },
        superAdminIds: [OPERATOR],
    });
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('ensureSetupCompletedMarker', () => {
    // Step 4 calls it after the four categories exist (`ensureCategories` before it).
    const FOUR = [
        { id: 11, name: 'settings' },
        { id: 12, name: 'access' },
        { id: 13, name: 'encryptionSettings' },
        { id: 14, name: 'passwordStore' },
    ];
    const markerValues = async (ct: CtApi) => {
        const id = (await ct.categories(MODULE)).find((c) => c.name === 'setupCompleted')?.id;
        return id === undefined ? null : ct.values(MODULE, id);
    };

    it('creates the category when missing, through ensureCategories (the one creation path, M3), and writes {"setupCompleted": true} once', async () => {
        const ct = instance(FOUR);
        const create = vi.spyOn(ct, 'createCategory');
        await ensureSetupCompletedMarker(ct, MODULE);
        const values = await markerValues(ct);
        expect(values).toHaveLength(1);
        expect(JSON.parse(values![0]!.value)).toEqual({ setupCompleted: true });
        // No other category was created.
        expect(create.mock.calls.map(([, c]) => c)).toEqual([{ name: 'setupCompleted', shorty: 'setC' }]);
    });

    it('does nothing twice: an existing category with a value gets neither a category nor a second value', async () => {
        const ct = instance(FOUR);
        await ensureSetupCompletedMarker(ct, MODULE);
        const create = vi.spyOn(ct, 'createCategory');
        const write = vi.spyOn(ct, 'createValue');
        await ensureSetupCompletedMarker(ct, MODULE);
        expect(create).not.toHaveBeenCalled();
        expect(write).not.toHaveBeenCalled();
        expect(await markerValues(ct)).toHaveLength(1);
    });

    it('writes the value into an existing but empty category, without creating the category again', async () => {
        const ct = instance([...FOUR, { id: 15, name: 'setupCompleted' }]);
        const create = vi.spyOn(ct, 'createCategory');
        await ensureSetupCompletedMarker(ct, MODULE);
        expect(create).not.toHaveBeenCalled();
        expect(await markerValues(ct)).toHaveLength(1);
    });
});

describe('deleteSetupCompleted', () => {
    const context = { moduleId: MODULE, me: { id: OPERATOR, name: 'Olga Operator' } };

    it('grants delete custom category with one bulk save, reads it back, then deletes the category', async () => {
        const ct = instance();
        await ensureSetupCompletedMarker(ct, MODULE);
        const id = (await ct.categories(MODULE)).find((c) => c.name === 'setupCompleted')!.id;
        const order: string[] = [];
        const realApply = ct.applyPermissions.bind(ct);
        const spyApply = vi.spyOn(ct, 'applyPermissions').mockImplementation(async (changes) => {
            order.push('apply');
            return realApply(changes);
        });
        const realOrigins = ct.permissionOrigins.bind(ct);
        vi.spyOn(ct, 'permissionOrigins').mockImplementation(async (id) => (order.push('read'), realOrigins(id)));
        const realDelete = ct.deleteCategory.bind(ct);
        vi.spyOn(ct, 'deleteCategory').mockImplementation(async (...a) => (order.push('delete'), realDelete(...a)));
        await deleteSetupCompleted(ct, context, OPERATOR);
        expect(order.slice(-3)).toEqual(['apply', 'read', 'delete']);
        const grants = spyApply.mock.calls.flatMap(([c]) => c).filter((c) => c.authId === 2054);
        expect(grants).toEqual([{ domainType: 'person', domainId: OPERATOR, operation: 'save', authId: 2054, dataId: [id] }]);
        expect((await ct.categories(MODULE)).map((c) => c.name)).not.toContain('setupCompleted');
    });

    it('is a no-op when the category is already gone', async () => {
        const ct = instance();
        const del = vi.spyOn(ct, 'deleteCategory');
        const write = vi.spyOn(ct, 'applyPermissions');
        await deleteSetupCompleted(ct, context, OPERATOR);
        expect(del).not.toHaveBeenCalled();
        // Only the see-all grant, no delete right.
        expect(write.mock.calls.flatMap(([c]) => c).some((c) => c.authId === 2054)).toBe(false);
    });

    it('does not delete when the right never becomes effective', async () => {
        const ct = instance([{ id: 15, name: 'setupCompleted' }]);
        const realApply = ct.applyPermissions.bind(ct);
        vi.spyOn(ct, 'applyPermissions').mockImplementation(async (changes) => realApply(changes.filter((c) => c.authId !== 2054)));
        const del = vi.spyOn(ct, 'deleteCategory');
        const settled = deleteSetupCompleted(ct, context, OPERATOR).catch((e: unknown) => e);
        await vi.runAllTimersAsync();
        expect(await settled).toBeInstanceOf(OperatorRightsNotEffectiveError);
        expect(del).not.toHaveBeenCalled();
    });
});
