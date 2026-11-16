import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CtApi } from '@/ct/api';
import { CtForbiddenError, CtHttpError } from '@/ct/errors';
import type { CtValue, Permissions } from '@/ct/types';
import { createFakeChurchTools } from '@/dev/fake-churchtools';
import { ChurchToolsKv } from '@/store/churchtools-kv';
import { ExtensionStore } from '@/store/repository';
import type { ParsedBackup } from './format';
import { planRestore, type RestorePlan, type WriteStep } from './plan';
import { executeRestore, RestoreError } from './restore';

const OPERATOR = 1;
const MODULE = 7;
const NONE: Permissions = {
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
const V2 = [
    { id: 11, name: 'settings' },
    { id: 12, name: 'access' },
    { id: 13, name: 'encryptionSettings' },
    { id: 14, name: 'passwordStore' },
];
const v = (id: number, dataCategoryId: number, value: unknown): CtValue => ({ id, dataCategoryId, value: JSON.stringify(value) });
const context = { moduleId: MODULE, me: { id: OPERATOR, name: 'Olga Operator' } };

/** The operator (super admin) sees the categories and holds no data rights yet: O1 comes from the restore. */
function instance(categories: { id: number; name: string }[], values: CtValue[]) {
    return createFakeChurchTools({
        moduleKey: 'ctpassstore',
        moduleId: MODULE,
        currentPersonId: OPERATOR,
        persons: [{ id: OPERATOR, firstName: 'Olga', lastName: 'Operator' }],
        groups: [],
        categories: categories.map((c) => ({ ...c, shorty: c.name })),
        values,
        permissions: { ...NONE, 'view custom category': categories.map((c) => c.id) },
        superAdminIds: [OPERATOR],
    });
}
const plan = (writes: WriteStep[]): Pick<RestorePlan, 'writes'> => ({ writes });
const step = (category: WriteStep['category'], deleteCount: number, values: unknown[]): WriteStep => ({ category, deleteCount, values });
const yes = async () => true;
const noProgress = () => undefined;

async function run(ct: CtApi, p: Pick<RestorePlan, 'writes'>, recheck: () => Promise<boolean> = yes, onProgress: (d: number, t: number) => void = noProgress) {
    const done = executeRestore(ct, context, OPERATOR, p as RestorePlan, onProgress, recheck).then(
        () => undefined,
        (e: unknown) => e,
    );
    await vi.runAllTimersAsync();
    return done;
}
async function stored(ct: CtApi, id: number): Promise<unknown[]> {
    return (await ct.values(MODULE, id)).map((x) => JSON.parse(x.value) as unknown);
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const FILE = { encryption: [{ publicKey: 'PEM' }], pw: [{ personId: 5, secondaryPwd: 'AAAA' }, { personId: 6, secondaryPwd: 'BBBB' }, { personId: 7, secondaryPwd: 'CCCC' }, { personId: 8, secondaryPwd: 'DDDD' }] };
const fullPlan = () =>
    plan([step('encryptionSettings', 1, FILE.encryption), step('passwordStore', 2, FILE.pw), step('access', 1, [{ schema: 2, revision: 1 }]), step('settings', 1, [{ schema: 2, revision: 3, backendUrl: 'https://pw.example' }])]);
const existing = () => [v(101, 11, { schema: 2, revision: 1 }), v(102, 12, { schema: 2, revision: 0 }), v(103, 13, { publicKey: 'OLD' }), v(104, 14, { personId: 1, secondaryPwd: 'X' }), v(105, 14, { personId: 2, secondaryPwd: 'Y' })];

describe('executeRestore', () => {
    it('writes the steps in plan order and deletes a category before it writes it', async () => {
        const ct = instance(V2, existing());
        const log: string[] = [];
        const del = ct.deleteValue.bind(ct);
        const create = ct.createValue.bind(ct);
        vi.spyOn(ct, 'deleteValue').mockImplementation(async (m, c, id) => (log.push(`del ${c}`), del(m, c, id)));
        vi.spyOn(ct, 'createValue').mockImplementation(async (m, c, val) => (log.push(`new ${c}`), create(m, c, val)));
        expect(await run(ct, fullPlan())).toBeUndefined();
        const compact = log.filter((x, i) => x !== log[i - 1]);
        expect(compact).toEqual(['del 13', 'new 13', 'del 14', 'new 14', 'del 12', 'new 12', 'del 11', 'new 11']);
        expect(await stored(ct, 13)).toEqual(FILE.encryption);
        expect(await stored(ct, 14)).toEqual(FILE.pw);
        expect(await stored(ct, 11)).toEqual([{ schema: 2, revision: 3, backendUrl: 'https://pw.example' }]);
    });

    it('deletes what is there now, not what the plan counted', async () => {
        const ct = instance(V2, existing());
        // The plan counted 0 passwordStore values; two are there.
        expect(await run(ct, plan([step('passwordStore', 0, FILE.pw)]))).toBeUndefined();
        expect(await stored(ct, 14)).toEqual(FILE.pw);
    });

    it('a second run after an interruption ends with exactly the file values (no duplicates)', async () => {
        const ct = instance(V2, existing());
        const create = ct.createValue.bind(ct);
        let n = 0;
        const spy = vi.spyOn(ct, 'createValue').mockImplementation(async (m, c, val) => {
            if (c === 14 && ++n === 3) throw new CtHttpError(500, 'boom');
            return create(m, c, val);
        });
        const failure = await run(ct, fullPlan());
        expect(failure).toBeInstanceOf(RestoreError);
        const error = failure as RestoreError;
        expect({ step: error.step, category: error.category, written: error.written }).toEqual({ step: 1, category: 'passwordStore', written: 2 });
        expect(error.cause).toBeInstanceOf(CtHttpError);
        // Later steps untouched.
        expect(await stored(ct, 11)).toEqual([{ schema: 2, revision: 1 }]);
        spy.mockRestore();
        expect(await run(ct, fullPlan())).toBeUndefined();
        expect(await stored(ct, 14)).toEqual(FILE.pw);
        expect(await stored(ct, 13)).toEqual(FILE.encryption);
        expect(await stored(ct, 12)).toEqual([{ schema: 2, revision: 1 }]);
    });

    it('never starts more than 9 ChurchTools calls in a second', async () => {
        const ct = instance(V2, existing());
        const starts: number[] = [];
        const wrapped = new Proxy(ct, {
            get(target, key, receiver) {
                const f = Reflect.get(target, key, receiver) as unknown;
                if (typeof f !== 'function') return f;
                return (...args: unknown[]) => (starts.push(Date.now()), (f as (...a: unknown[]) => unknown).apply(target, args));
            },
        });
        expect(await run(wrapped, fullPlan())).toBeUndefined();
        expect(starts.length).toBeGreaterThan(18);
        for (let i = 9; i < starts.length; i++) expect(starts[i]! - starts[i - 9]!).toBeGreaterThanOrEqual(1000);
    });

    it('retries a 403 right after the grant and then writes', async () => {
        const ct = instance(V2, existing());
        const spy = vi.spyOn(ct, 'values');
        spy.mockImplementationOnce(async () => {
            throw new CtForbiddenError('cached', 'view custom data');
        });
        expect(await run(ct, plan([step('passwordStore', 2, FILE.pw)]))).toBeUndefined();
        expect(spy.mock.calls.length).toBeGreaterThanOrEqual(2);
        expect(await stored(ct, 14)).toEqual(FILE.pw);
    });

    it('a 403 that stays is a RestoreError, not a silent partial write', async () => {
        const ct = instance(V2, existing());
        vi.spyOn(ct, 'createValue').mockImplementation(async () => {
            throw new CtForbiddenError('no', 'create custom data');
        });
        const error = (await run(ct, plan([step('passwordStore', 2, FILE.pw)]))) as RestoreError;
        expect(error).toBeInstanceOf(RestoreError);
        expect(error.cause).toBeInstanceOf(CtForbiddenError);
        expect(error.written).toBe(0);
    });

    it('a failing recheck stops before that category and writes nothing of it', async () => {
        const ct = instance(V2, existing());
        const recheck = vi.fn<() => Promise<boolean>>().mockResolvedValueOnce(true).mockResolvedValue(false);
        const error = (await run(ct, fullPlan(), recheck)) as RestoreError;
        expect(error).toBeInstanceOf(RestoreError);
        expect({ step: error.step, category: error.category, written: error.written, reason: error.reason }).toEqual({ step: 1, category: 'passwordStore', written: 0, reason: 'recheck' });
        expect(recheck).toHaveBeenCalledTimes(2);
        expect(await stored(ct, 13)).toEqual(FILE.encryption);
        expect((await stored(ct, 14)).length).toBe(2);
        expect(await stored(ct, 14)).toEqual([{ personId: 1, secondaryPwd: 'X' }, { personId: 2, secondaryPwd: 'Y' }]);
    });

    it('a recheck that throws stops too, with the original error as cause', async () => {
        const ct = instance(V2, existing());
        const boom = new Error('network');
        const error = (await run(ct, fullPlan(), async () => Promise.reject(boom))) as RestoreError;
        expect(error).toBeInstanceOf(RestoreError);
        expect(error.cause).toBe(boom);
        expect(error.step).toBe(0);
        expect(await stored(ct, 13)).toEqual([{ publicKey: 'OLD' }]);
    });

    it('reports progress up to done = total, with the fresh counts', async () => {
        const ct = instance(V2, existing());
        const calls: [number, number][] = [];
        // Plan counted 0 deletes; 2 exist: total is 2 + 4 = 6 at the end.
        expect(await run(ct, plan([step('passwordStore', 0, FILE.pw)]), yes, (d, t) => calls.push([d, t]))).toBeUndefined();
        const last = calls[calls.length - 1]!;
        expect(last).toEqual([6, 6]);
        expect(calls.map(([d]) => d)).toEqual([...calls.map(([d]) => d)].sort((a, b) => a - b));
        expect(calls.every(([d, t]) => d <= t)).toBe(true);
    });

    it('only adds rights: every grant is a save for the operator', async () => {
        const ct = instance(V2, existing());
        const apply = vi.spyOn(ct, 'applyPermissions');
        await run(ct, fullPlan());
        const changes = apply.mock.calls.flatMap(([c]) => c);
        expect(changes.length).toBeGreaterThan(0);
        expect(changes.every((c) => c.operation === 'save' && c.domainType === 'person' && c.domainId === OPERATOR)).toBe(true);
    });

    it('any other failure is a RestoreError with step, category, count written and the cause', async () => {
        const ct = instance(V2, existing());
        const del = vi.spyOn(ct, 'deleteValue').mockRejectedValue(new CtHttpError(500, 'x'));
        const error = (await run(ct, fullPlan())) as RestoreError;
        expect(error).toBeInstanceOf(RestoreError);
        expect({ step: error.step, category: error.category, written: error.written, reason: error.reason }).toEqual({ step: 0, category: 'encryptionSettings', written: 0, reason: 'write' });
        expect(error.cause).toBeInstanceOf(CtHttpError);
        expect(del).toHaveBeenCalledTimes(1);
    });

    it('does not put values into error messages', async () => {
        const ct = instance(V2, existing());
        vi.spyOn(ct, 'createValue').mockRejectedValue(new Error('x'));
        const error = (await run(ct, plan([step('passwordStore', 2, FILE.pw)]))) as RestoreError;
        expect(error.message).not.toContain('AAAA');
    });

    describe('setupCompleted (old layout)', () => {
        const OLD = [
            { id: 11, name: 'settings' },
            { id: 13, name: 'encryptionSettings' },
            { id: 14, name: 'passwordStore' },
        ];
        it('creates the category, grants the data rights on it and writes the values', async () => {
            const ct = instance(OLD, []);
            const apply = vi.spyOn(ct, 'applyPermissions');
            expect(await run(ct, plan([step('setupCompleted', 0, [{ done: true }]), step('settings', 0, [{ adminUsers: [1] }])]))).toBeUndefined();
            const category = (await ct.categories(MODULE)).find((c) => c.name === 'setupCompleted')!;
            expect(await stored(ct, category.id)).toEqual([{ done: true }]);
            const dataChanges = apply.mock.calls.flatMap(([c]) => c).filter((c) => c.dataId?.length === 1 && c.dataId[0] === category.id);
            expect(dataChanges.length).toBeGreaterThanOrEqual(3);
        });

        it('a layout-2 restore with backendUrl deletes the setupCompleted category, so the layout is new (I1)', async () => {
            const ct = instance([...V2, { id: 15, name: 'setupCompleted' }], [...existing(), v(201, 15, { setupCompleted: true })]);
            const settings = { schema: 2, revision: 1, backendUrl: 'https://pw.example' };
            const parsed = { format: 'ctpassstore-backup', formatVersion: 1, layout: 'v2', createdAt: '2026-11-16T10:00:00.000Z', instance: 'church.example.org', extensionVersion: '1.0.0', categories: { settings: [settings] } } as const;
            const current = { instance: 'church.example.org', categories: { settings: [{ schema: 2, revision: 1 }], setupCompleted: [{ setupCompleted: true }] }, missingCategories: [] };
            const planned = planRestore(parsed as unknown as ParsedBackup, current);
            expect(await run(ct, planned)).toBeUndefined();
            const kv = new ChurchToolsKv(ct, 'ctpassstore');
            expect(await kv.categoryNames()).not.toContain('setupCompleted');
            expect((await new ExtensionStore(kv).readStartup()).oldLayout).toBe(false);
        });

        it('a second run of a deleteCategory step after the category is gone is a no-op, not a failure', async () => {
            const ct = instance(V2, existing());
            const settingsStep = step('settings', 1, [{ schema: 2, revision: 3, backendUrl: 'https://pw.example' }]);
            const markerStep: WriteStep = { category: 'setupCompleted', deleteCount: 1, values: [], deleteCategory: true };
            expect(await run(ct, plan([settingsStep, markerStep]))).toBeUndefined();
            expect((await ct.categories(MODULE)).map((c) => c.name)).not.toContain('setupCompleted');
        });

        it('a delete-only step uses the existing category and never creates one', async () => {
            const ct = instance([...OLD, { id: 15, name: 'setupCompleted' }], [v(201, 15, { done: true })]);
            const create = vi.spyOn(ct, 'createCategory');
            expect(await run(ct, plan([step('setupCompleted', 1, [])]))).toBeUndefined();
            expect(create).not.toHaveBeenCalledWith(MODULE, expect.objectContaining({ name: 'setupCompleted' }));
            expect(await stored(ct, 15)).toEqual([]);
        });
    });
});
