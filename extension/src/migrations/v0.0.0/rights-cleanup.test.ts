import { afterEach, describe, expect, it, vi } from 'vitest';
import { CtForbiddenError, CtHttpError, type PermissionChange, type Permissions } from 'ct-utils';
import { createFakeChurchTools } from 'ct-utils/testing';
import { withOwnDataLevel } from '@/dev/fake-own-data';
import { NotOperatorError } from '@/setup/group-change';
import { changesFor, type RightIds } from '@/setup/rights';
import { applyCleanup, CleanupNotEffectiveError, cleanupCandidates, HoldersForbiddenError, type CleanupItem, type CleanupKeep } from './rights-cleanup';

const NONE: Permissions = {
    view: false,
    'create custom category': false,
    'view custom category': [],
    'edit custom category': [],
    'delete custom category': [],
    'view custom data': [],
    'create custom data': [],
    'edit custom data': [],
    'delete custom data': [],
};

// The fake's catalog: the module at 2050 … 2058.
const A = {
    view: 2050,
    viewCategory: 2051,
    createCategory: 2052,
    editCategory: 2053,
    deleteCategory: 2054,
    viewData: 2055,
    createData: 2056,
    editData: 2057,
    deleteData: 2058,
} as const;
const CAT = { settings: 1, access: 2, encryptionSettings: 3, passwordStore: 4 } as const;
/** The old layout's `setupCompleted`: a category of the module that isn't one of the four. */
const SETUP_COMPLETED = 5;

const OPERATOR = 1;
const SERVICE_USER = 2;
const OLD_ADMIN = 3;
const MEMBER = 4;
const USERS_GROUP = 10;
const ADMINS_GROUP = 11;
const OLD_GROUP = 12;
const MEMBER_STATUS = 1;
const KEEP: CleanupKeep = { operatorId: OPERATOR, serviceUserId: SERVICE_USER, groups: { users: USERS_GROUP, admins: ADMINS_GROUP } };

const change = (domainType: PermissionChange['domainType'], domainId: number, authId: number, dataId?: number[]): PermissionChange => ({
    domainType,
    domainId,
    operation: 'save',
    authId,
    ...(dataId ? { dataId } : {}),
});

/**
 * An old installation right after step 5: the operator holds O1 (and the rights they granted themselves), the users
 * and admins groups hold their table rows, the service user S1–S4 (resume case). Besides that, the rights the church
 * granted by hand.
 */
async function installation(options: { serviceUser?: boolean } = {}) {
    const ct = withOwnDataLevel(
        createFakeChurchTools({
            moduleKey: 'ctpassstore',
            moduleId: 7,
            currentPersonId: OPERATOR,
            superAdminIds: [OPERATOR],
            persons: [
                { id: OPERATOR, firstName: 'Olga', lastName: 'Operator' },
                { id: SERVICE_USER, firstName: 'CtPassStore', lastName: 'Service' },
                { id: OLD_ADMIN, firstName: 'Alma', lastName: 'Altadmin' },
                { id: MEMBER, firstName: 'Max', lastName: 'Mitglied', statusId: MEMBER_STATUS },
                { id: 5, firstName: 'Ute', lastName: 'User' },
                { id: 6, firstName: 'Adam', lastName: 'Admin' },
                { id: 7, firstName: 'Gerd', lastName: 'Gruppe' },
            ],
            groups: [
                { id: USERS_GROUP, name: 'CtPassStore Users', memberIds: [5] },
                // Step 5 prefilled the old `adminUsers` (the old admin among them); the operator sees them as a member.
                { id: ADMINS_GROUP, name: 'CtPassStore Admins', memberIds: [OPERATOR, 6, OLD_ADMIN] },
                { id: OLD_GROUP, name: 'Passwort-Admins', memberIds: [7] },
            ],
            groupRoles: [
                { id: 100, groupId: USERS_GROUP, isDefault: true },
                { id: 110, groupId: ADMINS_GROUP, isDefault: true },
                { id: 120, groupId: OLD_GROUP, isDefault: true, name: 'Teilnehmer' },
                { id: 121, groupId: OLD_GROUP },
            ],
            categories: [
                { id: CAT.settings, name: 'settings', shorty: 'settings' },
                { id: CAT.access, name: 'access', shorty: 'access' },
                { id: CAT.encryptionSettings, name: 'encryptionSettings', shorty: 'encryptionSettings' },
                { id: CAT.passwordStore, name: 'passwordStore', shorty: 'passwordStore' },
                { id: SETUP_COMPLETED, name: 'setupCompleted', shorty: 'setupCompleted' },
            ],
            values: [],
            permissions: NONE,
            masterdata: { statuses: [{ id: 0, name: 'Interessent' }, { id: MEMBER_STATUS, name: 'Mitglied' }], departments: [{ id: 1, name: 'Gemeinde' }], campuses: [{ id: 0, name: 'Haupt' }] },
        }),
    );
    const ids: RightIds = { catalog: await ct.permissionDefinitions(), categories: { ...CAT }, oauthClientId: 9, usersGroupId: USERS_GROUP, departmentIds: [1] };
    await ct.applyPermissions([
        // The operator: O1, `view custom category` on -1 (spec 3.2) and the two rights they grant themselves (W3).
        ...changesFor('operator', { kind: 'person', personId: OPERATOR }, ids),
    ]);
    await ct.applyPermissions([
        change('person', OPERATOR, A.viewCategory, [-1]),
        change('person', OPERATOR, A.view),
        change('person', OPERATOR, A.createCategory),
    ]);
    await ct.applyPermissions([
        // Granted by hand long ago: the operator may also edit the settings category itself.
        change('person', OPERATOR, A.editCategory, [CAT.settings]),
        ...changesFor('users', { kind: 'group', roleIds: [100] }, ids),
        ...changesFor('admins', { kind: 'group', roleIds: [110] }, ids),
    ]);
    if (options.serviceUser !== false) await ct.applyPermissions(changesFor('serviceUser', { kind: 'person', personId: SERVICE_USER }, ids));
    await ct.applyPermissions([
        // The old API user had more than S3.
        change('person', SERVICE_USER, A.editData, [CAT.settings]),
        // The users group got more than U2 by hand.
        change('group_role', 100, A.viewData, [CAT.passwordStore]),
        // An old admin with direct rights.
        change('person', OLD_ADMIN, A.createCategory),
        change('person', OLD_ADMIN, A.deleteCategory, [SETUP_COMPLETED]),
        change('person', OLD_ADMIN, A.viewData, [-1]),
        // The old admin group, through one of its roles.
        change('group_role', 120, A.view),
        change('group_role', 120, A.viewData, [CAT.settings, CAT.encryptionSettings, CAT.passwordStore]),
        change('group_role', 120, A.editData, [CAT.settings, CAT.passwordStore]),
        // Every member may see the extension and read the settings (and the old marker): granted by status.
        change('status', MEMBER_STATUS, A.view),
        change('status', MEMBER_STATUS, A.viewCategory, [CAT.settings]),
        change('status', MEMBER_STATUS, A.viewData, [CAT.settings, SETUP_COMPLETED]),
    ]);
    return { ct, ids };
}

const short = (i: CleanupItem) => `${i.domain.type}:${i.domain.id} ${i.right.replace('ctpassstore:', '')} ${i.dataId ?? 'flag'}${i.preselected ? ' *' : ''}`;

afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
});

describe('cleanupCandidates (wizard spec 7 step 7)', () => {
    it('lists every assignment of a module right outside the kept ones, one item per selection, preselected exactly per the rule', async () => {
        const { ct, ids } = await installation();
        const { items, unlisted } = await cleanupCandidates(ct, ids, KEEP, [SETUP_COMPLETED]);
        // `*` = preselected: every write right, and every right on encryptionSettings or passwordStore (also -1).
        expect(items.map(short)).toEqual([
            'person:1 edit custom category 1 *',
            'person:2 edit custom data 1 *',
            'person:3 create custom category flag *',
            'person:3 delete custom category 5 *',
            'person:3 view custom data -1 *',
            'status:1 view flag',
            'status:1 view custom category 1',
            'status:1 view custom data 1',
            'status:1 view custom data 5',
            'group_role:100 view custom data 4 *',
            'group_role:120 view flag',
            'group_role:120 view custom data 1',
            'group_role:120 view custom data 3 *',
            'group_role:120 view custom data 4 *',
            'group_role:120 edit custom data 1 *',
            'group_role:120 edit custom data 4 *',
        ]);
        expect(unlisted).toEqual([]);
    });

    it('names the affected categories: one, all four for -1, none of the four for another category, null for a flag', async () => {
        const { ct, ids } = await installation();
        const { items } = await cleanupCandidates(ct, ids, KEEP, [SETUP_COMPLETED]);
        const find = (s: string) => items.find((i) => short(i).startsWith(s));
        expect(find('person:3 view custom data -1')?.categories).toEqual(['settings', 'access', 'encryptionSettings', 'passwordStore']);
        expect(find('group_role:120 view custom data 3')?.categories).toEqual(['encryptionSettings']);
        expect(find('status:1 view custom data 5')?.categories).toEqual([]);
        expect(find('status:1 view flag')?.categories).toBeNull();
        expect(find('person:3 create custom category')?.categories).toBeNull();
        expect(find('person:3 view custom data -1')).toMatchObject({ authId: A.viewData, dataId: -1 });
    });

    it('never lists O1, the operator’s own rights, S1–S3 of the service user or the table rows of the users and admins groups', async () => {
        const { ct, ids } = await installation();
        const { items } = await cleanupCandidates(ct, ids, KEEP, [SETUP_COMPLETED]);
        const operator = items.filter((i) => i.domain.type === 'person' && i.domain.id === OPERATOR);
        expect(operator.map(short)).toEqual(['person:1 edit custom category 1 *']);
        const service = items.filter((i) => i.domain.type === 'person' && i.domain.id === SERVICE_USER);
        expect(service.map(short)).toEqual(['person:2 edit custom data 1 *']);
        expect(items.filter((i) => i.domain.type === 'group_role' && i.domain.id === 110)).toEqual([]);
        expect(items.filter((i) => i.domain.type === 'group_role' && i.domain.id === 100).map(short)).toEqual(['group_role:100 view custom data 4 *']);
    });

    it('without a service user yet, the old one’s rights are not protected by the S rows', async () => {
        const { ct, ids } = await installation();
        const { items } = await cleanupCandidates(ct, ids, { ...KEEP, serviceUserId: null }, [SETUP_COMPLETED]);
        const service = items.filter((i) => i.domain.type === 'person' && i.domain.id === SERVICE_USER).map(short);
        expect(service).toEqual(
            expect.arrayContaining(['person:2 view flag', 'person:2 create custom data 4 *', 'person:2 view custom data 3 *', 'person:2 view custom data 1', 'person:2 edit custom data 1 *']),
        );
    });

    it('rights granted by status are listed, a status `view` not preselected', async () => {
        const { ct, ids } = await installation();
        const { items } = await cleanupCandidates(ct, ids, KEEP, [SETUP_COMPLETED]);
        const status = items.filter((i) => i.domain.type === 'status');
        expect(status.map((i) => [i.right, i.preselected])).toEqual([
            ['ctpassstore:view', false],
            ['ctpassstore:view custom category', false],
            ['ctpassstore:view custom data', false],
            ['ctpassstore:view custom data', false],
        ]);
        expect(status[0]?.domain).toEqual({ type: 'status', id: MEMBER_STATUS, label: 'Mitglied' });
    });

    it('a write right granted by status is preselected', async () => {
        const { ct, ids } = await installation();
        await ct.applyPermissions([change('status', MEMBER_STATUS, A.createData, [CAT.passwordStore])]);
        const { items } = await cleanupCandidates(ct, ids, KEEP, [SETUP_COMPLETED]);
        expect(items.filter((i) => i.domain.type === 'status' && i.right === 'ctpassstore:create custom data').map(short)).toEqual(['status:1 create custom data 4 *']);
    });

    it('a status 0 is a real status: listed with its ID', async () => {
        const { ct, ids } = await installation();
        await ct.applyPermissions([change('status', 0, A.viewData, [CAT.passwordStore])]);
        vi.spyOn(ct, 'permissionHolders').mockImplementation(async (authId, dataId) =>
            authId === A.viewData && dataId === CAT.passwordStore ? [{ personId: 9, originTypes: ['status'], sources: [{ domainType: 'status', domainId: 0 }] }] : [],
        );
        const { items } = await cleanupCandidates(ct, ids, KEEP);
        expect(items.map(short)).toEqual(['status:0 view custom data 4 *']);
        expect(items[0]?.domain.label).toBe('Interessent');
    });

    it('labels: the person’s name, the status’ name, „group – role“; a label that can’t be read is #id, never a failed list', async () => {
        const { ct, ids } = await installation();
        const { items } = await cleanupCandidates(ct, ids, KEEP, [SETUP_COMPLETED]);
        const label = (type: string, id: number) => items.find((i) => i.domain.type === type && i.domain.id === id)?.domain.label;
        expect(label('person', OLD_ADMIN)).toBe('Alma Altadmin');
        expect(label('group_role', 120)).toBe('Passwort-Admins – Teilnehmer');
        expect(label('group_role', 100)).toBe('CtPassStore Users – #100');

        vi.spyOn(ct, 'person').mockRejectedValue(new CtForbiddenError());
        vi.spyOn(ct, 'groupDetails').mockRejectedValue(new CtHttpError(500));
        vi.spyOn(ct, 'personMasterdata').mockRejectedValue(new CtHttpError(500));
        const again = (await cleanupCandidates(ct, ids, KEEP, [SETUP_COMPLETED])).items;
        const label2 = (type: string, id: number) => again.find((i) => i.domain.type === type && i.domain.id === id)?.domain.label;
        expect(label2('person', OLD_ADMIN)).toBe('#3');
        expect(label2('group_role', 120)).toBe('#12 – Teilnehmer');
        expect(label2('status', MEMBER_STATUS)).toBe('#1');
    });

    it('finds the holders through every module right: flags without data, selections on each category of the module', async () => {
        const { ct, ids } = await installation();
        const holders = vi.spyOn(ct, 'permissionHolders');
        await cleanupCandidates(ct, ids, KEEP, [SETUP_COMPLETED]);
        const calls = holders.mock.calls.map(([authId, dataId]) => `${authId}:${dataId ?? '-'}`);
        expect(calls).toEqual(expect.arrayContaining(['2050:-', '2052:-']));
        for (const authId of [2051, 2053, 2054, 2055, 2056, 2057, 2058]) for (const category of [1, 2, 3, 4, 5]) expect(calls).toContain(`${authId}:${category}`);
        expect(calls).toHaveLength(2 + 7 * 5);
    });

    it('a holder whose right comes from an origin the step can’t change (group type role, public user) is reported as unlisted, a super admin isn’t', async () => {
        const { ct, ids } = await installation();
        vi.spyOn(ct, 'permissionHolders').mockImplementation(async (authId, dataId) =>
            authId === A.editData && dataId === CAT.passwordStore
                ? [
                      { personId: 7, originTypes: ['groupTypeRole'], sources: [{ domainType: 'other', originType: 'groupTypeRole' }] },
                      { personId: 8, originTypes: ['publicUser'], sources: [{ domainType: 'other', originType: 'publicUser' }] },
                      { personId: OPERATOR, originTypes: ['superAdmin'], sources: [{ domainType: 'other', originType: 'superAdmin' }] },
                      // A holder without sources (a layer that didn't fill them): unlisted, never silently dropped.
                      { personId: 9, originTypes: ['groupRole'] },
                  ]
                : [],
        );
        const { items, unlisted } = await cleanupCandidates(ct, ids, KEEP);
        expect(items).toEqual([]);
        expect(unlisted).toEqual([
            { personId: 7, right: 'ctpassstore:edit custom data', categories: ['passwordStore'], originType: 'groupTypeRole' },
            { personId: 8, right: 'ctpassstore:edit custom data', categories: ['passwordStore'], originType: 'publicUser' },
            { personId: 9, right: 'ctpassstore:edit custom data', categories: ['passwordStore'], originType: 'groupRole' },
        ]);
    });

    it('a 403 on listing the holders is HoldersForbiddenError, so the step can say so and offer skipping', async () => {
        const { ct, ids } = await installation();
        const e = await cleanupCandidates(ct.as(MEMBER), ids, KEEP).catch((x: unknown) => x);
        expect(e).toBeInstanceOf(HoldersForbiddenError);
        expect((e as HoldersForbiddenError).cause).toBeInstanceOf(CtForbiddenError);
        // Also on reading one domain's rights.
        vi.spyOn(ct, 'domainPermissions').mockRejectedValue(new CtForbiddenError());
        await expect(cleanupCandidates(ct, ids, KEEP)).rejects.toBeInstanceOf(HoldersForbiddenError);
    });

    it('any other failure while listing passes on unchanged', async () => {
        const { ct, ids } = await installation();
        vi.spyOn(ct, 'permissionHolders').mockRejectedValue(new CtHttpError(500));
        await expect(cleanupCandidates(ct, ids, KEEP)).rejects.toBeInstanceOf(CtHttpError);
    });
});

describe('applyCleanup', () => {
    const pick = (items: CleanupItem[], ...wanted: string[]) => wanted.map((w) => items.find((i) => short(i).replace(' *', '') === w)!);

    it('removes exactly the selected selections and keeps every other selection of the same assignment', async () => {
        const { ct, ids } = await installation();
        const { items } = await cleanupCandidates(ct, ids, KEEP, [SETUP_COMPLETED]);
        await applyCleanup(ct, pick(items, 'status:1 view custom data 1', 'group_role:120 view custom data 3', 'group_role:120 edit custom data 4', 'person:3 create custom category flag'), async () => true);
        expect(await ct.domainPermissions('status', MEMBER_STATUS)).toEqual(
            expect.arrayContaining([
                { authId: A.view, dataId: null },
                { authId: A.viewCategory, dataId: [CAT.settings] },
                { authId: A.viewData, dataId: [SETUP_COMPLETED] },
            ]),
        );
        expect(await ct.domainPermissions('group_role', 120)).toEqual(
            expect.arrayContaining([
                { authId: A.view, dataId: null },
                { authId: A.viewData, dataId: [CAT.settings, CAT.passwordStore] },
                { authId: A.editData, dataId: [CAT.settings] },
            ]),
        );
        const oldAdmin = await ct.domainPermissions('person', OLD_ADMIN);
        expect(oldAdmin.find((r) => r.authId === A.createCategory)).toBeUndefined();
        expect(oldAdmin).toHaveLength(2);
    });

    it('a `delete` that dropped a whole assignment would not matter: selections are removed by `replace`, only flags by `delete`', async () => {
        const { ct, ids } = await installation();
        const real = ct.applyPermissions.bind(ct);
        const sent: PermissionChange[] = [];
        // A ChurchTools whose `delete` ignores `dataId` and drops the whole assignment.
        vi.spyOn(ct, 'applyPermissions').mockImplementation(async (changes) => {
            sent.push(...changes);
            await real(changes.map((c) => (c.operation === 'delete' ? { domainType: c.domainType, domainId: c.domainId, operation: 'delete', authId: c.authId } : c)));
        });
        const { items } = await cleanupCandidates(ct, ids, KEEP, [SETUP_COMPLETED]);
        await applyCleanup(ct, pick(items, 'status:1 view custom data 1', 'status:1 view flag'), async () => true);
        expect(sent).toHaveLength(2);
        expect(sent).toEqual(
            expect.arrayContaining([
                { domainType: 'status', domainId: MEMBER_STATUS, operation: 'delete', authId: A.view },
                { domainType: 'status', domainId: MEMBER_STATUS, operation: 'replace', authId: A.viewData, dataId: [SETUP_COMPLETED] },
            ]),
        );
        expect(await ct.domainPermissions('status', MEMBER_STATUS)).toEqual([
            { authId: A.viewCategory, dataId: [CAT.settings] },
            { authId: A.viewData, dataId: [SETUP_COMPLETED] },
        ]);
    });

    it('removing every selection of a right sends `replace` with []', async () => {
        const { ct, ids } = await installation();
        const { items } = await cleanupCandidates(ct, ids, KEEP, [SETUP_COMPLETED]);
        const apply = vi.spyOn(ct, 'applyPermissions');
        await applyCleanup(ct, pick(items, 'group_role:120 edit custom data 1', 'group_role:120 edit custom data 4'), async () => true);
        expect(apply.mock.calls.flat(2)).toEqual([{ domainType: 'group_role', domainId: 120, operation: 'replace', authId: A.editData, dataId: [] }]);
        expect((await ct.domainPermissions('group_role', 120)).find((r) => r.authId === A.editData)).toBeUndefined();
    });

    it('reads each domain fresh right before: a selection added meanwhile stays, one removed meanwhile is not sent', async () => {
        const { ct, ids } = await installation();
        const { items } = await cleanupCandidates(ct, ids, KEEP, [SETUP_COMPLETED]);
        await ct.applyPermissions([
            change('group_role', 120, A.viewData, [CAT.access]),
            { domainType: 'person', domainId: OLD_ADMIN, operation: 'replace', authId: A.deleteCategory, dataId: [] },
        ]);
        const apply = vi.spyOn(ct, 'applyPermissions');
        await applyCleanup(ct, pick(items, 'group_role:120 view custom data 4', 'person:3 delete custom category 5'), async () => true);
        expect(apply.mock.calls.flat(2)).toEqual([{ domainType: 'group_role', domainId: 120, operation: 'replace', authId: A.viewData, dataId: [CAT.settings, CAT.encryptionSettings, CAT.access] }]);
    });

    it('runs the operator check before each domain’s write; a failed check stops before writing that domain', async () => {
        const { ct, ids } = await installation();
        const { items } = await cleanupCandidates(ct, ids, KEEP, [SETUP_COMPLETED]);
        const order: string[] = [];
        const real = ct.applyPermissions.bind(ct);
        const read = ct.domainPermissions.bind(ct);
        vi.spyOn(ct, 'applyPermissions').mockImplementation(async (changes) => {
            order.push(`write ${changes[0]?.domainType}`);
            await real(changes);
        });
        vi.spyOn(ct, 'domainPermissions').mockImplementation(async (type, id) => {
            order.push(`read ${type}`);
            return read(type, id);
        });
        let checks = 0;
        const recheck = vi.fn(async () => {
            order.push('check');
            return ++checks < 2;
        });
        const e = await applyCleanup(ct, pick(items, 'person:3 create custom category flag', 'status:1 view flag'), recheck).catch((x: unknown) => x);
        expect(e).toBeInstanceOf(NotOperatorError);
        expect(order.slice(0, 3)).toEqual(['check', 'read person', 'write person']);
        expect(order.slice(-1)).toEqual(['check']);
        // The status wasn't touched.
        expect((await read('status', MEMBER_STATUS)).find((r) => r.authId === A.view)).toBeDefined();
    });

    it('tries a write again that ChurchTools refuses because of its rights cache (403)', async () => {
        const { ct, ids } = await installation();
        const { items } = await cleanupCandidates(ct, ids, KEEP, [SETUP_COMPLETED]);
        vi.useFakeTimers();
        const apply = vi.spyOn(ct, 'applyPermissions').mockRejectedValueOnce(new CtForbiddenError());
        const result = applyCleanup(ct, pick(items, 'group_role:120 edit custom data 4'), async () => true).then(() => 'done', (x: unknown) => x);
        await vi.runAllTimersAsync();
        expect(await result).toBe('done');
        expect(apply).toHaveBeenCalledTimes(2);
        expect((await ct.domainPermissions('group_role', 120)).find((r) => r.authId === A.editData)?.dataId).toEqual([CAT.settings]);
    });

    it('reads back until the removed rights are gone and the others unchanged; one that stays is CleanupNotEffectiveError', async () => {
        vi.useFakeTimers();
        const { ct, ids } = await installation();
        const { items } = await cleanupCandidates(ct, ids, KEEP, [SETUP_COMPLETED]);
        // ChurchTools answers 204 but changes nothing.
        vi.spyOn(ct, 'applyPermissions').mockResolvedValue(undefined);
        const read = vi.spyOn(ct, 'domainPermissions');
        const result = applyCleanup(ct, pick(items, 'group_role:120 edit custom data 4'), async () => true).catch((x: unknown) => x);
        await vi.runAllTimersAsync();
        const e = await result;
        expect(e).toBeInstanceOf(CleanupNotEffectiveError);
        expect((e as CleanupNotEffectiveError).domains).toEqual([{ type: 'group_role', id: 120, label: 'Passwort-Admins – Teilnehmer' }]);
        // One fresh read before, then the read-backs (first try plus three waits).
        expect(read.mock.calls.length).toBe(5);
    });

    it('a read-back where another right changed too is not effective either (others must stay unchanged)', async () => {
        vi.useFakeTimers();
        const { ct, ids } = await installation();
        const { items } = await cleanupCandidates(ct, ids, KEEP, [SETUP_COMPLETED]);
        const real = ct.applyPermissions.bind(ct);
        vi.spyOn(ct, 'applyPermissions').mockImplementation(async (changes) => {
            await real(changes);
            // Something removed more than asked.
            await real([{ domainType: 'group_role', domainId: 120, operation: 'replace', authId: A.viewData, dataId: [] }]);
        });
        const result = applyCleanup(ct, pick(items, 'group_role:120 edit custom data 4'), async () => true).catch((x: unknown) => x);
        await vi.runAllTimersAsync();
        expect(await result).toBeInstanceOf(CleanupNotEffectiveError);
    });

    it('nothing selected writes nothing and asks nothing', async () => {
        const { ct } = await installation();
        const apply = vi.spyOn(ct, 'applyPermissions');
        const recheck = vi.fn(async () => true);
        await applyCleanup(ct, [], recheck);
        expect(apply).not.toHaveBeenCalled();
        expect(recheck).not.toHaveBeenCalled();
    });

    it('a flag item never deletes a right the domain now holds with a selection', async () => {
        const { ct, ids } = await installation();
        const { items } = await cleanupCandidates(ct, ids, KEEP, [SETUP_COMPLETED]);
        const flag = pick(items, 'person:3 create custom category flag')[0]!;
        const real = ct.domainPermissions.bind(ct);
        vi.spyOn(ct, 'domainPermissions').mockImplementation(async (type, id) =>
            (await real(type, id)).map((r) => (type === 'person' && r.authId === A.createCategory ? { authId: r.authId, dataId: [CAT.settings] } : r)),
        );
        const apply = vi.spyOn(ct, 'applyPermissions');
        await applyCleanup(ct, [flag], async () => true);
        expect(apply).not.toHaveBeenCalled();
    });

    it('a domain whose selected rights are all gone already writes nothing', async () => {
        const { ct, ids } = await installation();
        const { items } = await cleanupCandidates(ct, ids, KEEP, [SETUP_COMPLETED]);
        await ct.applyPermissions([{ domainType: 'person', domainId: OLD_ADMIN, operation: 'delete', authId: A.createCategory }]);
        const apply = vi.spyOn(ct, 'applyPermissions');
        await applyCleanup(ct, pick(items, 'person:3 create custom category flag'), async () => true);
        expect(apply).not.toHaveBeenCalled();
    });
});
