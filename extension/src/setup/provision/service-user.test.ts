import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CtHttpError, CtPasswordNotSetError, CtValidationError, type CtApi, type CtPersonMasterdata, type Permissions } from 'ct-utils';
import { createFakeChurchTools, type FakeCtSeed } from 'ct-utils/testing';
import { withOwnDataLevel } from '@/dev/fake-own-data';
import { checkRights, effectiveRightsOf } from '../check-rights';
import type { RightIds } from '../rights';
import {
    describeServiceUser,
    ensureServiceUser,
    grantServiceUser,
    isOurLogin,
    serviceUserForm,
    ServiceUserLoginTakenError,
    ServiceUserNotOursError,
    ServiceUserRightsNotEffectiveError,
    ServiceUserWithoutLoginError,
    setServicePassword,
} from './service-user';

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
const CHOICE = { statusId: 0, departmentId: 1, campusId: 0 };
const PASSWORD = 'Generated0Service0Password0Abc12';

function instance(over: Partial<FakeCtSeed> = {}) {
    return withOwnDataLevel(
        createFakeChurchTools({
            moduleKey: 'ctpassstore',
            moduleId: 7,
            currentPersonId: OPERATOR,
            persons: [{ id: OPERATOR, firstName: 'Olga', lastName: 'Operator' }],
            groups: [],
            categories: [11, 12, 13, 14].map((id) => ({ id, name: `c${id}`, shorty: `c${id}` })),
            values: [],
            permissions: NO_RIGHTS,
            superAdminIds: [OPERATOR],
            ...over,
        }),
    );
}

async function rightIds(ct: CtApi, departmentIds = [1]): Promise<RightIds> {
    return {
        catalog: await ct.permissionDefinitions(),
        categories: { settings: 11, access: 12, encryptionSettings: 13, passwordStore: 14 },
        departmentIds,
    };
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 15, 10, 0, 0));
});
afterEach(() => vi.useRealTimers());

describe('serviceUserForm', () => {
    const md = (departments: number, campuses: number): CtPersonMasterdata => ({
        statuses: [
            { id: 0, name: 'Interessent' },
            { id: 1, name: 'Freund' },
        ],
        departments: Array.from({ length: departments }, (_, i) => ({ id: i + 1, name: `D${i + 1}` })),
        campuses: Array.from({ length: campuses }, (_, i) => ({ id: i, name: `C${i}` })),
    });

    it('one department and one campus are chosen automatically', () => {
        const form = serviceUserForm(md(1, 1));
        expect(form).toMatchObject({ chooseDepartment: false, chooseCampus: false, departmentId: 1, campusId: 0 });
        // Campus 0 is a real campus (measured), not "none".
        expect(form.campusId).toBe(0);
    });

    it('two departments ask the operator, without a preselection', () => {
        const form = serviceUserForm(md(2, 1));
        expect(form.chooseDepartment).toBe(true);
        expect(form.departmentId).toBeUndefined();
        expect(form.departments.map((d) => d.id)).toEqual([1, 2]);
        expect(form).toMatchObject({ chooseCampus: false, campusId: 0 });
        expect(serviceUserForm(md(1, 2))).toMatchObject({ chooseDepartment: false, chooseCampus: true, campusId: undefined });
    });

    it('the status is always the operator'+"'s choice, from the instance's list", () => {
        const form = serviceUserForm(md(1, 1));
        expect(form.statuses).toEqual([
            { id: 0, name: 'Interessent' },
            { id: 1, name: 'Freund' },
        ]);
        expect(form).not.toHaveProperty('statusId');
    });
});

describe('ensureServiceUser', () => {
    it('creates CtPassStore API with the login ctpassstore-api and no email', async () => {
        const ct = instance({ privacyMandatory: false });
        const create = vi.spyOn(ct, 'createPerson');
        const result = await ensureServiceUser(ct, CHOICE);
        expect(result).toEqual({ personId: expect.any(Number), cmsUserId: 'ctpassstore-api', created: true });
        expect(create).toHaveBeenCalledTimes(1);
        expect(create.mock.calls[0]![0]).toEqual({ firstName: 'CtPassStore', lastName: 'API', cmsUserId: 'ctpassstore-api', statusId: 0, departmentIds: [1], campusId: 0 });
        expect(await ct.personCmsUserId(result.personId)).toBe('ctpassstore-api');
    });

    it('privacy fields are sent only when mandatory: first value of each validOptions and today'+"'s date", async () => {
        const optional = instance({ privacyMandatory: false });
        const once = vi.spyOn(optional, 'createPerson');
        await ensureServiceUser(optional, CHOICE);
        expect(once.mock.calls.map(([p]) => p.privacy)).toEqual([undefined]);

        const mandatory = instance({ privacyMandatory: true });
        const twice = vi.spyOn(mandatory, 'createPerson');
        const result = await ensureServiceUser(mandatory, CHOICE);
        expect(result.created).toBe(true);
        expect(twice.mock.calls.map(([p]) => p.privacy)).toEqual([undefined, { typeId: 1, whoId: 1, date: '2026-11-15' }]);
    });

    it('a taken cmsUserId moves to -2, and the privacy values learnt on the way are kept', async () => {
        const ct = instance({ privacyMandatory: true, persons: [{ id: OPERATOR, firstName: 'O', lastName: 'O' }, { id: 50, firstName: 'Old', lastName: 'One', cmsUserId: 'ctpassstore-api' }] });
        const create = vi.spyOn(ct, 'createPerson');
        const result = await ensureServiceUser(ct, CHOICE);
        expect(result).toMatchObject({ cmsUserId: 'ctpassstore-api-2', created: true });
        // 1: ctpassstore-api without privacy (taken + privacy named together, measured), 2: -2 with privacy.
        expect(create.mock.calls.map(([p]) => [p.cmsUserId, p.privacy !== undefined])).toEqual([
            ['ctpassstore-api', false],
            ['ctpassstore-api-2', true],
        ]);
    });

    it('tries up to -9, then fails with a named error', async () => {
        const taken = ['ctpassstore-api', ...[2, 3, 4, 5, 6, 7, 8, 9].map((n) => `ctpassstore-api-${n}`)];
        const ct = instance({ privacyMandatory: false, persons: [{ id: OPERATOR, firstName: 'O', lastName: 'O' }, ...taken.map((cmsUserId, i) => ({ id: 60 + i, firstName: 'X', lastName: 'Y', cmsUserId }))] });
        const create = vi.spyOn(ct, 'createPerson');
        await expect(ensureServiceUser(ct, CHOICE)).rejects.toBeInstanceOf(ServiceUserLoginTakenError);
        expect(create.mock.calls.map(([p]) => p.cmsUserId)).toEqual(taken);
    });

    it('an existing service user is reused: nothing is created, its login is read', async () => {
        const ct = instance({ persons: [{ id: OPERATOR, firstName: 'O', lastName: 'O' }, { id: 70, firstName: 'CtPassStore', lastName: 'API', cmsUserId: 'ctpassstore-api-3' }] });
        const create = vi.spyOn(ct, 'createPerson');
        expect(await ensureServiceUser(ct, CHOICE, { personId: 70 })).toEqual({ personId: 70, cmsUserId: 'ctpassstore-api-3', created: false });
        expect(create).not.toHaveBeenCalled();
    });

    it('an existing person without a login is refused; a deleted one passes the 404 on', async () => {
        const ct = instance({ persons: [{ id: OPERATOR, firstName: 'O', lastName: 'O' }, { id: 71, firstName: 'No', lastName: 'Login' }] });
        await expect(ensureServiceUser(ct, CHOICE, { personId: 71 })).rejects.toBeInstanceOf(ServiceUserWithoutLoginError);
        await expect(ensureServiceUser(ct, CHOICE, { personId: 999 })).rejects.toMatchObject({ name: 'CtHttpError', status: 404 });
    });

    it('a stored person with another login is not reused without the operator’s confirmation; confirmed, it is', async () => {
        const ct = instance({ persons: [{ id: OPERATOR, firstName: 'O', lastName: 'O' }, { id: 72, firstName: 'Vera', lastName: 'Victim', cmsUserId: 'vera' }] });
        const create = vi.spyOn(ct, 'createPerson');
        await expect(ensureServiceUser(ct, CHOICE, { personId: 72 })).rejects.toBeInstanceOf(ServiceUserNotOursError);
        expect(await ensureServiceUser(ct, CHOICE, { personId: 72, confirmed: true })).toEqual({ personId: 72, cmsUserId: 'vera', created: false });
        expect(create).not.toHaveBeenCalled();
    });

    it('other validation errors are not retried', async () => {
        const ct = instance({ privacyMandatory: false });
        const create = vi.spyOn(ct, 'createPerson');
        const error = await ensureServiceUser(ct, { ...CHOICE, statusId: 42 }).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(CtValidationError);
        expect(create).toHaveBeenCalledTimes(1);
    });

    it('a second privacy refusal is not retried again', async () => {
        const privacyError = new CtValidationError('There are validation errors', [
            { fieldId: 'privacyPolicyAgreementTypeId', messageKey: 'validation.db.field.option', validOptions: [3] },
            { fieldId: 'privacyPolicyAgreementWhoId', messageKey: 'validation.db.field.option', validOptions: [2] },
        ]);
        const createPerson = vi.fn<CtApi['createPerson']>().mockRejectedValue(privacyError);
        const ct = { privacyFieldsMandatory: async () => true, createPerson } as unknown as CtApi;
        await expect(ensureServiceUser(ct, CHOICE)).rejects.toBe(privacyError);
        expect(createPerson.mock.calls.map(([p]) => p.privacy)).toEqual([undefined, { typeId: 3, whoId: 2, date: '2026-11-15' }]);
    });
});

describe('isOurLogin and describeServiceUser', () => {
    it('only the logins the wizard creates are ours: ctpassstore-api and -2 … -9', () => {
        for (const login of ['ctpassstore-api', 'ctpassstore-api-2', 'ctpassstore-api-9']) expect(isOurLogin(login)).toBe(true);
        for (const login of ['', 'vera', 'ctpassstore-api-1', 'ctpassstore-api-10', 'ctpassstore-api-', 'CTPASSSTORE-API', ' ctpassstore-api', 'ctpassstore-api2', 'ctpassstore-apix'])
            expect(isOurLogin(login)).toBe(false);
    });

    it('names the stored person: name, login, ID and whether it is ours', async () => {
        const ct = instance({
            persons: [
                { id: OPERATOR, firstName: 'O', lastName: 'O' },
                { id: 70, firstName: 'CtPassStore', lastName: 'API', cmsUserId: 'ctpassstore-api-3' },
                { id: 72, firstName: 'Vera', lastName: 'Victim', cmsUserId: 'vera' },
                { id: 73, firstName: 'No', lastName: 'Login' },
            ],
        });
        expect(await describeServiceUser(ct, 70)).toEqual({ personId: 70, firstName: 'CtPassStore', lastName: 'API', cmsUserId: 'ctpassstore-api-3', ours: true });
        expect(await describeServiceUser(ct, 72)).toEqual({ personId: 72, firstName: 'Vera', lastName: 'Victim', cmsUserId: 'vera', ours: false });
        expect(await describeServiceUser(ct, 73)).toEqual({ personId: 73, firstName: 'No', lastName: 'Login', cmsUserId: '', ours: false });
        await expect(describeServiceUser(ct, 999)).rejects.toMatchObject({ status: 404 });
    });
});

describe('grantServiceUser', () => {
    it('a person that already holds refused rights gets nothing: no grant, refused before applyPermissions', async () => {
        const ct = instance({ persons: [{ id: OPERATOR, firstName: 'O', lastName: 'O' }, { id: 72, firstName: 'Vera', lastName: 'Victim', cmsUserId: 'vera', statusId: 0 }], statusSecurityLevels: { 0: 2 } });
        const apply = vi.spyOn(ct, 'applyPermissions');
        const error = (await grantServiceUser(ct, 72, await rightIds(ct)).catch((e: unknown) => e)) as ServiceUserRightsNotEffectiveError;
        expect(error).toBeInstanceOf(ServiceUserRightsNotEffectiveError);
        expect(error.excess).toEqual(['churchdb:security level person']);
        expect(apply).not.toHaveBeenCalled();
        expect(await ct.domainPermissions('person', 72)).toEqual([]);
    });

    it('a churchdb deny-list right held before the grant refuses it too, before applyPermissions', async () => {
        const ct = instance({ persons: [{ id: OPERATOR, firstName: 'O', lastName: 'O' }, { id: 72, firstName: 'Vera', lastName: 'Victim', cmsUserId: 'vera' }] });
        const writeAccess = (await ct.permissionDefinitions()).get('churchdb:write access')!;
        await ct.applyPermissions([{ domainType: 'person', domainId: 72, operation: 'save', authId: writeAccess }]);
        const apply = vi.spyOn(ct, 'applyPermissions');
        const error = (await grantServiceUser(ct, 72, await rightIds(ct)).catch((e: unknown) => e)) as ServiceUserRightsNotEffectiveError;
        expect(error.excess).toEqual(['churchdb:write access']);
        expect(apply).not.toHaveBeenCalled();
    });

    it('grants S1–S4 with one bulk call, and the service user then passes the rights check', async () => {
        const ct = instance({ privacyMandatory: false });
        const { personId } = await ensureServiceUser(ct, CHOICE);
        const ids = await rightIds(ct);
        const apply = vi.spyOn(ct, 'applyPermissions');
        await grantServiceUser(ct, personId, ids);
        expect(apply).toHaveBeenCalledTimes(1);
        expect(apply.mock.calls[0]![0].every((c) => c.domainType === 'person' && c.domainId === personId && c.operation === 'save')).toBe(true);
        const rights = effectiveRightsOf(await ct.permissionOrigins(personId));
        // The status gives `security level person` 1 (as measured), seen as the list [1].
        expect(rights.churchdb?.['security level person']).toEqual([1]);
        const service = checkRights({
            ids,
            groups: {
                users: { groupId: 1, createdBySetup: true, details: 'unknown', roles: 'unknown', memberIds: 'unknown' },
                admins: { groupId: 2, createdBySetup: true, details: 'unknown', roles: 'unknown', memberIds: 'unknown' },
            },
            serviceUser: { personId, createdBySetup: true, rights },
            operatorIds: [],
            categoryHolders: 'unknown',
            membershipEditors: 'unknown',
            ownDataStatuses: 'unknown',
        }).filter((f) => f.holder === 'serviceUser');
        expect(service).toEqual([{ level: 'ok', rule: 1, holder: 'serviceUser', right: '', detail: 'rightsCheck.ok' }]);
    });

    it('gives the level to see its own login name, which the status may not give', async () => {
        const ct = instance({ privacyMandatory: false });
        const { personId } = await ensureServiceUser(ct, CHOICE);
        const own = async () => effectiveRightsOf(await ct.permissionOrigins(personId)).churchdb?.['security level view own data'];
        expect(await own()).toBeUndefined();
        await grantServiceUser(ct, personId, await rightIds(ct));
        expect(await own()).toEqual([2]);
    });

    it('a repeated grant is harmless (bulk save is repeatable)', async () => {
        const ct = instance({ privacyMandatory: false });
        const { personId } = await ensureServiceUser(ct, CHOICE);
        const ids = await rightIds(ct);
        await grantServiceUser(ct, personId, ids);
        await expect(grantServiceUser(ct, personId, ids)).resolves.toBeUndefined();
    });

    it('throws a named error after the retries when S1–S4 have no effect (bulk answers 204 for an unknown person)', async () => {
        const ct = instance();
        const ids = await rightIds(ct);
        const applyPermissions = vi.fn<CtApi['applyPermissions']>(async () => undefined);
        const permissionOrigins = vi.fn<CtApi['permissionOrigins']>(async () => []);
        const settled = grantServiceUser({ applyPermissions, permissionOrigins } as unknown as CtApi, 80, ids).catch((e: unknown) => e);
        await vi.advanceTimersByTimeAsync(1000 + 2000 + 4000);
        const error = await settled;
        expect(error).toBeInstanceOf(ServiceUserRightsNotEffectiveError);
        expect((error as ServiceUserRightsNotEffectiveError).failed).toEqual(expect.arrayContaining(['ctpassstore:view', 'churchdb:view alldata']));
        // One read before the grant, then the first read back and three retries.
        expect(permissionOrigins).toHaveBeenCalledTimes(5);
        expect(applyPermissions).toHaveBeenCalledTimes(1);
    });

    it('waits for ChurchTools'+"'s cache: effective on a later read passes", async () => {
        const ct = instance({ privacyMandatory: false });
        const { personId } = await ensureServiceUser(ct, CHOICE);
        const ids = await rightIds(ct);
        const real = ct.permissionOrigins.bind(ct);
        // The read before the grant is real; the first read back still sees nothing (cache).
        const origins = vi.spyOn(ct, 'permissionOrigins').mockImplementationOnce(real).mockResolvedValueOnce([]).mockImplementation(real);
        const done = grantServiceUser(ct, personId, ids);
        await vi.advanceTimersByTimeAsync(1000);
        await expect(done).resolves.toBeUndefined();
        expect(origins).toHaveBeenCalledTimes(3);
    });

    it('rights beyond the backend'+"'s rules fail it too: a status with a higher security level, a churchdb deny-list right", async () => {
        const high = instance({ privacyMandatory: false, statusSecurityLevels: { 0: 2 } });
        const { personId } = await ensureServiceUser(high, CHOICE);
        const settled = grantServiceUser(high, personId, await rightIds(high)).catch((e: unknown) => e);
        await vi.advanceTimersByTimeAsync(7000);
        expect(((await settled) as ServiceUserRightsNotEffectiveError).failed).toEqual(['churchdb:security level person']);

        const ct = instance({ privacyMandatory: false });
        const user = await ensureServiceUser(ct, CHOICE);
        const writeAccess = (await ct.permissionDefinitions()).get('churchdb:write access')!;
        await ct.applyPermissions([{ domainType: 'person', domainId: user.personId, operation: 'save', authId: writeAccess }]);
        const denied = grantServiceUser(ct, user.personId, await rightIds(ct)).catch((e: unknown) => e);
        await vi.advanceTimersByTimeAsync(7000);
        const error = (await denied) as ServiceUserRightsNotEffectiveError;
        expect(error).toBeInstanceOf(ServiceUserRightsNotEffectiveError);
        expect(error.failed).toEqual(['churchdb:write access']);
        expect(error.message).toContain('churchdb:write access');
    });

    it('rights beyond the rules are named as excess and fail at once: waiting for the cache can’t remove them', async () => {
        const high = instance({ privacyMandatory: false, statusSecurityLevels: { 0: 2 } });
        const { personId } = await ensureServiceUser(high, CHOICE);
        const origins = vi.spyOn(high, 'permissionOrigins');
        const error = (await grantServiceUser(high, personId, await rightIds(high)).catch((e: unknown) => e)) as ServiceUserRightsNotEffectiveError;
        expect(error).toBeInstanceOf(ServiceUserRightsNotEffectiveError);
        expect(error.excess).toEqual(['churchdb:security level person']);
        expect(origins).toHaveBeenCalledTimes(1);
    });

    it('missing rights only: nothing is named as excess', async () => {
        const ct = instance();
        const ids = await rightIds(ct);
        const permissionOrigins = vi.fn<CtApi['permissionOrigins']>(async () => []);
        const settled = grantServiceUser({ applyPermissions: async () => undefined, permissionOrigins } as unknown as CtApi, 80, ids).catch((e: unknown) => e);
        await vi.advanceTimersByTimeAsync(7000);
        expect(((await settled) as ServiceUserRightsNotEffectiveError).excess).toEqual([]);
    });

    it('a deleted person (404 on the origins) is passed on at once', async () => {
        const ct = instance();
        const ids = await rightIds(ct);
        const permissionOrigins = vi.fn<CtApi['permissionOrigins']>().mockRejectedValue(new CtHttpError(404, 'Person [80] not found.'));
        await expect(grantServiceUser({ applyPermissions: async () => undefined, permissionOrigins } as unknown as CtApi, 80, ids)).rejects.toMatchObject({ status: 404 });
        expect(permissionOrigins).toHaveBeenCalledTimes(1);
    });
});

describe('setServicePassword', () => {
    it("'set' for a JSON answer with status success", async () => {
        const ct = instance({ privacyMandatory: false });
        const { personId } = await ensureServiceUser(ct, CHOICE);
        const call = vi.spyOn(ct, 'setPersonPassword');
        expect(await setServicePassword(ct, personId, PASSWORD)).toBe('set');
        expect(call).toHaveBeenCalledWith(personId, PASSWORD);
        expect(ct.passwordsSet()).toEqual([personId]);
    });

    it("'manual' when ChurchTools has switched AJAX off (fake switch ajaxDisabled)", async () => {
        const ct = instance({ privacyMandatory: false });
        const { personId } = await ensureServiceUser(ct, CHOICE);
        ct.setAjaxDisabled(true);
        expect(await setServicePassword(ct, personId, PASSWORD)).toBe('manual');
        expect(ct.passwordsSet()).toEqual([]);
    });

    it("'manual' for HTTP 500, an HTML answer, status error or fail, a network error and anything thrown", async () => {
        const failures: unknown[] = [
            new CtPasswordNotSetError({ httpStatus: 500 }),
            new CtPasswordNotSetError({}),
            new CtPasswordNotSetError({ answer: 'error' }),
            new CtPasswordNotSetError({ answer: 'fail' }),
            new CtHttpError(500),
            new TypeError('Failed to fetch'),
            'not even an error',
        ];
        for (const failure of failures) {
            const ct = { setPersonPassword: vi.fn<CtApi['setPersonPassword']>().mockRejectedValue(failure) } as unknown as CtApi;
            expect(await setServicePassword(ct, 80, PASSWORD), String(failure)).toBe('manual');
        }
        const fake = instance({ privacyMandatory: false });
        const { personId } = await ensureServiceUser(fake, CHOICE);
        fake.failNext(500);
        expect(await setServicePassword(fake, personId, PASSWORD)).toBe('manual');
    });

    it('the password never appears in an error message or on the console', async () => {
        const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
        try {
            const ct = { setPersonPassword: vi.fn<CtApi['setPersonPassword']>().mockRejectedValue(new Error(`refused ${PASSWORD}`)) } as unknown as CtApi;
            expect(await setServicePassword(ct, 80, PASSWORD)).toBe('manual');
            // The service-user steps around it never see the password at all; their errors name rights and logins only.
            const taken = instance({
                privacyMandatory: false,
                persons: [{ id: OPERATOR, firstName: 'O', lastName: 'O' }, ...['', ...[2, 3, 4, 5, 6, 7, 8, 9].map((n) => `-${n}`)].map((s, i) => ({ id: 60 + i, firstName: 'X', lastName: 'Y', cmsUserId: `ctpassstore-api${s}` }))],
            });
            const error = (await ensureServiceUser(taken, CHOICE).catch((e: unknown) => e)) as Error;
            expect(error.message).not.toContain(PASSWORD);
            for (const spy of spies) for (const args of spy.mock.calls) expect(JSON.stringify(args)).not.toContain(PASSWORD);
        } finally {
            spies.forEach((s) => s.mockRestore());
        }
    });
});
