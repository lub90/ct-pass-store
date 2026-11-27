import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CtForbiddenError, type CtApi, type DomainRight, type OriginEntry, type Permissions } from 'ct-utils';
import { createFakeChurchTools } from 'ct-utils/testing';
import { CATEGORY_NAMES, rowsFor, type RightIds } from '../rights';
import { deleteSetupCompleted, ensureCategories, ensureSetupCompletedMarker, grantCategoryRights, grantOperator, OperatorRightsNotEffectiveError } from './categories';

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

const VIEW_CATEGORY_AUTH = 2051;
function operatorCalls(rows: DomainRight[] = [{ authId: VIEW_CATEGORY_AUTH, dataId: [-1] }]) {
    return {
        whoami: async () => ({ id: OPERATOR, firstName: 'O', lastName: 'O' }),
        permissionDefinitions: async () => new Map([['ctpassstore:view custom category', VIEW_CATEGORY_AUTH]]),
        applyPermissions: vi.fn<CtApi['applyPermissions']>(async () => undefined),
        domainPermissions: vi.fn<CtApi['domainPermissions']>(async () => rows),
    };
}

describe('ensureCategories', () => {
    it('only missing categories are created', async () => {
        const ct = instance([
            { id: 11, name: 'settings' },
            { id: 12, name: 'access' },
        ]);
        const create = vi.spyOn(ct, 'createCategory');
        const { ids, created } = await ensureCategories(ct, MODULE);
        expect(created).toEqual(['encryptionSettings', 'passwordStore']);
        expect(create.mock.calls.map(([, c]) => c)).toEqual([
            { name: 'encryptionSettings', shorty: 'eSett' },
            { name: 'passwordStore', shorty: 'pwdSt' },
        ]);
        expect(ids.settings).toBe(11);
        expect(ids.access).toBe(12);
        expect(new Set(Object.values(ids)).size).toBe(4);
    });

    it('creates all four with their shorties on an empty instance, and a second run creates nothing', async () => {
        const ct = instance();
        const first = await ensureCategories(ct, MODULE);
        expect(first.created).toEqual([...CATEGORY_NAMES]);
        const create = vi.spyOn(ct, 'createCategory');
        // The operator sees the categories only after O1 (resuming reuses what exists).
        await grantOperator(ct, OPERATOR, await ids(first.ids));
        const second = await ensureCategories(ct, MODULE);
        expect(second).toEqual({ ids: first.ids, created: [], extraIds: {} });
        expect(create).not.toHaveBeenCalled();
        expect((await ct.categories(MODULE)).map((c) => c.shorty).sort()).toEqual(['acc', 'eSett', 'pwdSt', 'sett']);
    });

    it('a category created meanwhile is reused', async () => {
        const settings = { id: 5, name: 'settings', shorty: 'sett' };
        let nextId = 100;
        const categories = vi.fn<CtApi['categories']>().mockResolvedValueOnce([]).mockResolvedValue([settings]);
        const createCategory = vi.fn<CtApi['createCategory']>(async (_m, c) => ({ id: nextId++, ...c }));
        const { ids, created } = await ensureCategories({ ...operatorCalls(), categories, createCategory } as unknown as CtApi, MODULE);
        expect(ids.settings).toBe(5);
        expect(created).toEqual(['access', 'encryptionSettings', 'passwordStore']);
        expect(createCategory).toHaveBeenCalledTimes(3);
        // Listed first, then again right before each of the four creates (the second list already has settings).
        expect(categories).toHaveBeenCalledTimes(5);
    });

    it('lists again right before each create, so a category that shows up later is not created twice', async () => {
        const present = new Map<string, number>();
        const categories = vi.fn<CtApi['categories']>(async () => [...present].map(([name, id]) => ({ id, name, shorty: name })));
        const createCategory = vi.fn<CtApi['createCategory']>(async (_m, c) => {
            // Somebody else creates the next category while this one is being created.
            if (c.name === 'settings') present.set('access', 77);
            present.set(c.name, 50 + present.size);
            return { id: present.get(c.name)!, ...c };
        });
        const { ids, created } = await ensureCategories({ ...operatorCalls(), categories, createCategory } as unknown as CtApi, MODULE);
        expect(ids.access).toBe(77);
        expect(created).not.toContain('access');
    });

    it('first lets the operator see all categories (view custom category, -1) in one bulk call, then lists', async () => {
        const order: string[] = [];
        const calls = operatorCalls();
        calls.applyPermissions.mockImplementation(async () => void order.push('grant'));
        const categories = vi.fn<CtApi['categories']>(async () => (order.push('list'), []));
        const createCategory = vi.fn<CtApi['createCategory']>(async (_m, c) => ({ id: 50 + order.length, ...c }));
        await ensureCategories({ ...calls, categories, createCategory } as unknown as CtApi, MODULE);
        expect(order[0]).toBe('grant');
        expect(calls.applyPermissions).toHaveBeenCalledTimes(1);
        expect(calls.applyPermissions.mock.calls[0]![0]).toEqual([{ domainType: 'person', domainId: OPERATOR, operation: 'save', authId: VIEW_CATEGORY_AUTH, dataId: [-1] }]);
    });

    it('after a create failed on the 3rd category, a second run reuses the first two (they are visible, not hidden)', async () => {
        const ct = instance();
        const real = ct.createCategory.bind(ct);
        let calls = 0;
        vi.spyOn(ct, 'createCategory').mockImplementation(async (...args) => {
            if (++calls === 3) throw new Error('connection lost');
            return real(...args);
        });
        await expect(ensureCategories(ct, MODULE)).rejects.toThrow('connection lost');
        const second = await ensureCategories(ct, MODULE);
        expect(second.created).toEqual(['encryptionSettings', 'passwordStore']);
        const all = await ct.categories(MODULE);
        expect(all.map((c) => c.name).sort()).toEqual([...CATEGORY_NAMES].sort());
    });

    it('a run that stopped before grantOperator leaves nothing a resume would create again', async () => {
        const ct = instance();
        const first = await ensureCategories(ct, MODULE); // then the tab is closed: no grantOperator
        const second = await ensureCategories(ct, MODULE);
        expect(second).toEqual({ ids: first.ids, created: [], extraIds: {} });
        expect((await ct.categories(MODULE)).map((c) => c.name).sort()).toEqual([...CATEGORY_NAMES].sort());
    });

    it('stops with a named error when the all-categories right does not become effective', async () => {
        const calls = operatorCalls([]);
        const createCategory = vi.fn();
        const settled = ensureCategories({ ...calls, categories: async () => [], createCategory } as unknown as CtApi, MODULE).catch((e: unknown) => e);
        await vi.advanceTimersByTimeAsync(7000);
        expect(await settled).toBeInstanceOf(OperatorRightsNotEffectiveError);
        expect(createCategory).not.toHaveBeenCalled();
    });

    it('a grant of specific categories only is not the all-categories right', async () => {
        const calls = operatorCalls([{ authId: VIEW_CATEGORY_AUTH, dataId: [1, 2, 3, 4] }]);
        const createCategory = vi.fn();
        const settled = ensureCategories({ ...calls, categories: async () => [], createCategory } as unknown as CtApi, MODULE).catch((e: unknown) => e);
        await vi.advanceTimersByTimeAsync(7000);
        expect(await settled).toBeInstanceOf(OperatorRightsNotEffectiveError);
        expect(createCategory).not.toHaveBeenCalled();
    });

    it('does not swallow the 403 of a missing "create custom category"', async () => {
        const ct = createFakeChurchTools({
            moduleKey: 'ctpassstore',
            moduleId: MODULE,
            currentPersonId: OPERATOR,
            persons: [{ id: OPERATOR, firstName: 'O', lastName: 'O' }],
            groups: [],
            categories: [],
            values: [],
            permissions: { ...NO_RIGHTS, 'create custom category': false },
            superAdminIds: [OPERATOR],
        });
        await expect(ensureCategories(ct, MODULE)).rejects.toMatchObject({ name: 'CtForbiddenError', missing: 'create custom category' });
    });
});

const CATEGORIES = { settings: 1, access: 2, encryptionSettings: 3, passwordStore: 4 };
async function ids(categories: Record<(typeof CATEGORY_NAMES)[number], number>): Promise<RightIds> {
    const catalog = await instance().permissionDefinitions();
    return { catalog, categories, departmentIds: [1] };
}

describe('grantOperator', () => {
    it('gives O1 on all four categories, in one bulk call', async () => {
        const ct = instance();
        const { ids: categoryIds } = await ensureCategories(ct, MODULE);
        const apply = vi.spyOn(ct, 'applyPermissions');
        await grantOperator(ct, OPERATOR, await ids(categoryIds));
        expect(apply).toHaveBeenCalledTimes(1);
        const changes = apply.mock.calls[0]![0];
        expect(changes.every((c) => c.domainType === 'person' && c.domainId === OPERATOR && c.operation === 'save')).toBe(true);
        const origins = await ct.permissionOrigins(OPERATOR);
        const all = Object.values(categoryIds).sort();
        for (const row of rowsFor('operator')) {
            const entry = origins.find((o) => o.module === row.module && o.auth === row.key);
            // `view custom category` also has the all-categories grant (-1) of `ensureCategories`.
            expect(entry?.effectiveValue, row.key).toEqual(expect.arrayContaining(all));
        }
        // The operator now lists all four categories.
        expect((await ct.categories(MODULE)).map((c) => c.id).sort()).toEqual(all);
    });

    describe('verification (ChurchTools answers 204 for rights that have no effect)', () => {
        const rightIds = async (): Promise<RightIds> => ids(CATEGORIES);
        const effectiveEntries = async (value: (key: string) => OriginEntry['effectiveValue']): Promise<OriginEntry[]> => {
            const catalog = (await rightIds()).catalog;
            return rowsFor('operator').map((r) => ({ module: r.module, auth: r.key, authId: catalog.get(`${r.module}:${r.key}`)!, originTypes: ['person'], effectiveValue: value(r.key) }));
        };

        it('throws a named error when O1 is not effective after the retries', async () => {
            const applyPermissions = vi.fn<CtApi['applyPermissions']>(async () => undefined);
            const permissionOrigins = vi.fn<CtApi['permissionOrigins']>(async () => []);
            const settled = grantOperator({ applyPermissions, permissionOrigins } as unknown as CtApi, OPERATOR, await rightIds()).catch((e: unknown) => e);
            await vi.advanceTimersByTimeAsync(1000 + 2000 + 4000);
            const error = await settled;
            expect(error).toBeInstanceOf(OperatorRightsNotEffectiveError);
            expect((error as OperatorRightsNotEffectiveError).missing).toContain('view custom data');
            expect(permissionOrigins).toHaveBeenCalledTimes(4);
            expect(applyPermissions).toHaveBeenCalledTimes(1);
        });

        it('a superAdmin origin of [-1] and no grant of the operator is not effective', async () => {
            const catalog = (await rightIds()).catalog;
            const entries: OriginEntry[] = rowsFor('operator').map((r) => ({
                module: r.module,
                auth: r.key,
                authId: catalog.get(`${r.module}:${r.key}`)!,
                originTypes: ['superAdmin'],
                effectiveValue: [-1],
            }));
            const settled = grantOperator({ applyPermissions: async () => undefined, permissionOrigins: async () => entries } as unknown as CtApi, OPERATOR, await rightIds()).catch((e: unknown) => e);
            await vi.advanceTimersByTimeAsync(7000);
            const error = await settled;
            expect(error).toBeInstanceOf(OperatorRightsNotEffectiveError);
            expect((error as OperatorRightsNotEffectiveError).missing.length).toBe(5);
        });

        it('a right that covers only some of the categories counts as missing', async () => {
            const entries = await effectiveEntries((key) => (key === 'edit custom data' ? [1, 2, 3] : [1, 2, 3, 4]));
            const settled = grantOperator(
                { applyPermissions: async () => undefined, permissionOrigins: async () => entries } as unknown as CtApi,
                OPERATOR,
                await rightIds(),
            ).catch((e: unknown) => e);
            await vi.advanceTimersByTimeAsync(7000);
            expect(((await settled) as OperatorRightsNotEffectiveError).missing).toEqual(['edit custom data']);
        });

        it('waits for ChurchTools'+"'s cache: effective on the second read passes", async () => {
            const full = await effectiveEntries(() => [1, 2, 3, 4]);
            const permissionOrigins = vi.fn<CtApi['permissionOrigins']>().mockResolvedValueOnce([]).mockResolvedValue(full);
            const done = grantOperator({ applyPermissions: async () => undefined, permissionOrigins } as unknown as CtApi, OPERATOR, await rightIds());
            await vi.advanceTimersByTimeAsync(1000);
            await expect(done).resolves.toBeUndefined();
            expect(permissionOrigins).toHaveBeenCalledTimes(2);
        });

        it('a 403 on the bulk call is not retried or hidden', async () => {
            const applyPermissions = vi.fn<CtApi['applyPermissions']>().mockRejectedValue(new CtForbiddenError('no', 'administer persons'));
            await expect(grantOperator({ applyPermissions } as unknown as CtApi, OPERATOR, await rightIds())).rejects.toMatchObject({ missing: 'administer persons' });
            expect(applyPermissions).toHaveBeenCalledTimes(1);
        });
    });
});

describe('ensureCategories with extra categories', () => {
    const MARKER = { name: 'setupCompleted', shorty: 'setC' };

    it('creates an extra category on request and returns its ID, never by default', async () => {
        const plain = await ensureCategories(instance(), MODULE);
        expect(plain.extraIds).toEqual({});
        const ct = instance();
        const result = await ensureCategories(ct, MODULE, [MARKER]);
        expect(result.extraIds.setupCompleted).toBeTypeOf('number');
        expect(result.created).toEqual([...CATEGORY_NAMES]);
        expect((await ct.categories(MODULE)).map((c) => c.name)).toContain('setupCompleted');
    });

    it('reuses an existing extra category', async () => {
        const ct = instance([{ id: 15, name: 'setupCompleted' }]);
        const create = vi.spyOn(ct, 'createCategory');
        const result = await ensureCategories(ct, MODULE, [MARKER]);
        expect(result.extraIds.setupCompleted).toBe(15);
        expect(create.mock.calls.map(([, c]) => c.name)).not.toContain('setupCompleted');
    });

    it('creates a missing extra category with its shorty, reuses it the second time, never lists it as created', async () => {
        const ct = instance([{ id: 3, name: 'settings' }]);
        const create = vi.spyOn(ct, 'createCategory');
        const extra = [{ name: 'marker', shorty: 'mrk' }];
        const r = await ensureCategories(ct, MODULE, extra);
        expect(create.mock.calls.map(([, c]) => c)).toContainEqual({
            name: 'marker',
            shorty: 'mrk',
        });
        expect(r.created).toEqual(['access', 'encryptionSettings', 'passwordStore']);
        expect(Object.keys(r.extraIds)).toEqual(['marker']);
        const again = await ensureCategories(ct, MODULE, extra);
        expect(again.extraIds.marker).toBe(r.extraIds.marker);
        expect(create.mock.calls.filter(([, c]) => c.name === 'marker')).toHaveLength(1);
    });

    it('an extra category gets the same see-all grant first and list-again-before-create as the four', async () => {
        const ct = instance();
        const apply = vi.spyOn(ct, 'applyPermissions');
        const list = vi.spyOn(ct, 'categories');
        const create = vi.spyOn(ct, 'createCategory');
        await ensureCategories(ct, MODULE, [MARKER]);
        expect(apply).toHaveBeenCalledTimes(1);
        expect(apply.mock.invocationCallOrder[0]).toBeLessThan(list.mock.invocationCallOrder[0]!);
        // one list at the start, one more right before each of the five creates
        expect(list).toHaveBeenCalledTimes(1 + 5);
        expect(create).toHaveBeenCalledTimes(5);
    });

    it('an extra category that appeared meanwhile is reused, not created twice', async () => {
        const ct = instance();
        const real = ct.categories.bind(ct);
        let calls = 0;
        vi.spyOn(ct, 'categories').mockImplementation(async (m) => {
            if (++calls === 6) await ct.createCategory(MODULE, MARKER); // another tab, before the extra's re-list
            return real(m);
        });
        const create = vi.spyOn(ct, 'createCategory');
        await ensureCategories(ct, MODULE, [MARKER]);
        expect(create.mock.calls.filter(([, c]) => c.name === 'setupCompleted')).toHaveLength(1);
    });

    it.each([
        [[{ name: 'settings', shorty: 'x' }]],
        [
            [
                { name: 'm', shorty: 'a' },
                { name: 'm', shorty: 'b' },
            ],
        ],
    ])('refuses %j before any call', async (extra) => {
        const ct = instance();
        const spies = [
            vi.spyOn(ct, 'whoami'),
            vi.spyOn(ct, 'permissionDefinitions'),
            vi.spyOn(ct, 'applyPermissions'),
            vi.spyOn(ct, 'categories'),
            vi.spyOn(ct, 'createCategory'),
        ];
        await expect(ensureCategories(ct, MODULE, extra)).rejects.toThrow(/is not allowed/);
        expect(spies.map((s) => s.mock.calls.length)).toEqual([0, 0, 0, 0, 0]);
    });
});

describe('grantCategoryRights', () => {
    it('grants the listed rights on the categories in one bulk call and reads them back', async () => {
        const ct = instance([{ id: 15, name: 'setupCompleted' }]);
        const apply = vi.spyOn(ct, 'applyPermissions');
        await grantCategoryRights(ct, OPERATOR, [15], ['view custom data', 'delete custom data']);
        expect(apply).toHaveBeenCalledTimes(1);
        expect(apply.mock.calls[0]![0]).toHaveLength(2);
        expect(apply.mock.calls[0]![0].every((c) => c.operation === 'save' && c.domainId === OPERATOR && c.dataId?.join() === '15')).toBe(true);
        const held = await ct.globalPermissions();
        expect(held['view custom data']).toContain(15);
        expect(held['delete custom data']).toContain(15);
    });

    it('a grant of -1 (all categories) the operator already holds counts: read back from the own grants, not the ID list (I4)', async () => {
        const ct = instance([{ id: 15, name: 'setupCompleted' }]);
        const authId = (await ct.permissionDefinitions()).get('ctpassstore:delete custom data')!;
        await ct.applyPermissions([{ domainType: 'person', domainId: OPERATOR, operation: 'save', authId, dataId: [-1] }]);
        // ChurchTools answers 204 but the save adds nothing new: only the -1 grant can prove the right. The effective
        // ID list (`globalPermissions`) drops -1 (api.ts keeps positive IDs only), so it can't.
        vi.spyOn(ct, 'applyPermissions').mockResolvedValue(undefined);
        const global = ct.globalPermissions.bind(ct);
        vi.spyOn(ct, 'globalPermissions').mockImplementation(async () => ({ ...(await global()), 'delete custom data': [] }));
        const settled = grantCategoryRights(ct, OPERATOR, [15], ['delete custom data']).catch((e: unknown) => e);
        await vi.runAllTimersAsync();
        expect(await settled).toBeUndefined();
    });

    it('the super admin origin alone proves nothing (it gives none of the module’s rights)', async () => {
        const ct = instance([{ id: 15, name: 'setupCompleted' }]);
        vi.spyOn(ct, 'applyPermissions').mockResolvedValue(undefined);
        const origins = vi.spyOn(ct, 'permissionOrigins');
        const settled = grantCategoryRights(ct, OPERATOR, [15], ['view custom data']).catch((e: unknown) => e);
        await vi.runAllTimersAsync();
        expect(await settled).toMatchObject({ name: 'OperatorRightsNotEffectiveError', missing: ['view custom data'] });
        expect(origins).toHaveBeenCalledWith(OPERATOR);
    });

    it('fails with OperatorRightsNotEffectiveError naming the right when it does not become effective', async () => {
        const ct = instance([{ id: 15, name: 'setupCompleted' }]);
        vi.spyOn(ct, 'applyPermissions').mockResolvedValue(undefined);
        const settled = grantCategoryRights(ct, OPERATOR, [15], ['delete custom data']).catch((e: unknown) => e);
        await vi.runAllTimersAsync();
        expect(await settled).toMatchObject({ name: 'OperatorRightsNotEffectiveError', missing: ['delete custom data'] });
    });
});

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
