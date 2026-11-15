import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CtApi } from '@/ct/api';
import { CtHttpError } from '@/ct/errors';
import type { Permissions } from '@/ct/types';
import { createFakeChurchTools } from '@/dev/fake-churchtools';
import { authIdOf } from '../rights';
import { createBackendOAuthClient, deleteBackendOAuthClient, grantLogin, httpsOrigin, InstanceNotHttpsError, LoginRightNotEffectiveError } from './oauth-client';

const OPERATOR = 1;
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

function instance() {
    return createFakeChurchTools({
        moduleKey: 'ctpassstore',
        moduleId: 7,
        currentPersonId: OPERATOR,
        persons: [{ id: OPERATOR, firstName: 'Olga', lastName: 'Operator' }],
        groups: [],
        categories: [],
        values: [],
        permissions: NONE,
        superAdminIds: [OPERATOR],
    });
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('httpsOrigin', () => {
    it('is the origin of an https address with a host, else null', () => {
        expect(httpsOrigin('https://ct.example/sub/')).toBe('https://ct.example');
        for (const base of ['http://ct.example', 'https:', 'file:///x', 'not a url', '']) expect(httpsOrigin(base), base).toBeNull();
    });
});

describe('createBackendOAuthClient', () => {
    it('refuses an instance that isn’t https before creating anything', async () => {
        const ct = instance();
        const create = vi.spyOn(ct, 'createOAuthClient');
        await expect(createBackendOAuthClient(ct, 'http://ct.example')).rejects.toBeInstanceOf(InstanceNotHttpsError);
        expect(create).not.toHaveBeenCalled();
    });

    it('creates a confidential client CtPassStore with the redirect URI of the extension', async () => {
        const ct = instance();
        const create = vi.spyOn(ct, 'createOAuthClient');
        const client = await createBackendOAuthClient(ct, 'https://example.church.tools');
        expect(create).toHaveBeenCalledWith('CtPassStore', 'https://example.church.tools/ccm/ctpassstore/auth/callback');
        expect(client).toEqual({ id: expect.any(Number), identifier: expect.any(String), secret: expect.any(String) });
        expect(client.secret).not.toBe('');
    });

    it('takes the origin of the instance, whatever trailing path or slash it has', async () => {
        const ct = instance();
        const create = vi.spyOn(ct, 'createOAuthClient');
        await createBackendOAuthClient(ct, 'https://example.church.tools/');
        expect(create).toHaveBeenCalledWith('CtPassStore', 'https://example.church.tools/ccm/ctpassstore/auth/callback');
    });

    it('an unusable instance address throws before any request', async () => {
        const ct = instance();
        const create = vi.spyOn(ct, 'createOAuthClient');
        await expect(createBackendOAuthClient(ct, 'not an address')).rejects.toThrow();
        expect(create).not.toHaveBeenCalled();
    });

    it("a failure of ChurchTools passes on as it is, and the module adds nothing of the answer", async () => {
        const ct = instance();
        vi.spyOn(ct, 'createOAuthClient').mockRejectedValue(new CtHttpError(500, 'boom'));
        await expect(createBackendOAuthClient(ct, 'https://example.church.tools')).rejects.toMatchObject({ status: 500 });
    });
});

describe('deleteBackendOAuthClient', () => {
    it('deletes by identifier', async () => {
        const ct = instance();
        const del = vi.spyOn(ct, 'deleteOAuthClient');
        const { identifier } = await createBackendOAuthClient(ct, 'https://example.church.tools');
        await deleteBackendOAuthClient(ct, identifier);
        expect(del).toHaveBeenCalledWith(identifier);
        await expect(ct.deleteOAuthClient(identifier)).rejects.toMatchObject({ status: 404 });
    });
});

describe('grantLogin', () => {
    const roles = { users: [100, 101], admins: [200] };

    async function ids(ct: CtApi) {
        return { catalog: await ct.permissionDefinitions(), categories: { settings: 1, access: 2, encryptionSettings: 3, passwordStore: 4 }, departmentIds: [1] };
    }
    const rights = async (ct: CtApi, roleId: number) => {
        const authId = authIdOf({ module: 'churchcore', key: 'login to external system' }, (await ct.permissionDefinitions()));
        return (await ct.domainPermissions('group_role', roleId)).filter((r) => r.authId === authId);
    };
    const withRoles = () =>
        createFakeChurchTools({
            moduleKey: 'ctpassstore',
            moduleId: 7,
            currentPersonId: OPERATOR,
            persons: [{ id: OPERATOR, firstName: 'Olga', lastName: 'Operator' }],
            groups: [
                { id: 10, name: 'Users', memberIds: [] },
                { id: 11, name: 'Admins', memberIds: [] },
            ],
            groupRoles: [
                { id: 100, groupId: 10 },
                { id: 101, groupId: 10 },
                { id: 200, groupId: 11 },
            ],
            categories: [],
            values: [],
            permissions: NONE,
            superAdminIds: [OPERATOR],
        });

    it('grants the login right for the client to every role, and nothing else', async () => {
        const ct = withRoles();
        const apply = vi.spyOn(ct, 'applyPermissions');
        const { catalog } = await ids(ct);
        await grantLogin(ct, [...roles.users, ...roles.admins], 42, catalog);
        const authId = authIdOf({ module: 'churchcore', key: 'login to external system' }, catalog);
        expect(apply).toHaveBeenCalledTimes(1);
        expect(apply.mock.calls[0]![0]).toEqual([100, 101, 200].map((domainId) => ({ domainType: 'group_role', domainId, operation: 'save', authId, dataId: [42] })));
        for (const role of [100, 101, 200]) expect(await rights(ct, role)).toEqual([{ authId, dataId: [42] }]);
    });

    it('repeating the grant is harmless, and a duplicate role is granted once', async () => {
        const ct = withRoles();
        const { catalog } = await ids(ct);
        await grantLogin(ct, [100, 100], 42, catalog);
        await grantLogin(ct, [100], 42, catalog);
        expect((await rights(ct, 100))[0]!.dataId).toEqual([42]);
    });

    it('without a role it throws before any request', async () => {
        const ct = withRoles();
        const apply = vi.spyOn(ct, 'applyPermissions');
        const { catalog } = await ids(ct);
        await expect(grantLogin(ct, [], 42, catalog)).rejects.toThrow();
        expect(apply).not.toHaveBeenCalled();
    });

    it('a role ChurchTools ignores (204 without effect) ends in LoginRightNotEffectiveError after the retries', async () => {
        const ct = withRoles();
        const { catalog } = await ids(ct);
        // The fake keeps the row for any role; ChurchTools drops it (measured), so the read-back shows nothing for 999.
        const real = ct.domainPermissions.bind(ct);
        const read = vi.spyOn(ct, 'domainPermissions').mockImplementation(async (type, id) => (id === 999 ? [] : real(type, id)));
        const outcome = grantLogin(ct, [100, 999], 42, catalog).catch((e: unknown) => e);
        await vi.advanceTimersByTimeAsync(1000 + 2000 + 4000);
        const error = await outcome;
        expect(error).toBeInstanceOf(LoginRightNotEffectiveError);
        expect((error as LoginRightNotEffectiveError).roleIds).toEqual([999]);
        expect(read.mock.calls.length).toBeGreaterThanOrEqual(4);
    });

    it('a right that shows up on the second read passes', async () => {
        const ct = withRoles();
        const { catalog } = await ids(ct);
        const real = ct.domainPermissions.bind(ct);
        let calls = 0;
        vi.spyOn(ct, 'domainPermissions').mockImplementation(async (type, id) => (++calls <= 3 ? [] : real(type, id)));
        const done = grantLogin(ct, [100, 101, 200], 42, catalog);
        await vi.advanceTimersByTimeAsync(1000);
        await expect(done).resolves.toBeUndefined();
    });

    it('the right for another client does not count', async () => {
        const ct = withRoles();
        const { catalog } = await ids(ct);
        const authId = authIdOf({ module: 'churchcore', key: 'login to external system' }, catalog);
        vi.spyOn(ct, 'domainPermissions').mockResolvedValue([{ authId, dataId: [41] }]);
        const outcome = grantLogin(ct, [100], 42, catalog).catch((e: unknown) => e);
        await vi.advanceTimersByTimeAsync(7000);
        expect(await outcome).toBeInstanceOf(LoginRightNotEffectiveError);
    });

    it('a catalog without the login right throws', async () => {
        const ct = withRoles();
        await expect(grantLogin(ct, [100], 42, new Map())).rejects.toThrow(/login to external system/);
    });
});
