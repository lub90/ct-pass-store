import { afterEach, describe, expect, it, vi } from 'vitest';
import { CtForbiddenError, type CtApi } from 'ct-utils';
import { createFakeChurchTools } from 'ct-utils/testing';
import type { AccessV2 } from '@/model/schemas';
import type { RightIds } from '@/setup/rights';
import { grantGroup } from './reinstall';

describe('grantGroup', () => {
    afterEach(() => vi.useRealTimers());

    it('tries the grant again that ChurchTools refuses because of its rights cache (403)', async () => {
        const fake: CtApi = createFakeChurchTools({
            moduleKey: 'ctpassstore',
            moduleId: 7,
            currentPersonId: 1,
            persons: [],
            categories: [],
            values: [],
            permissions: {
                view: true,
                'create custom category': true,
                'view custom category': [],
                'edit custom category': [],
                'delete custom category': [],
                'view custom data': [],
                'create custom data': [],
                'edit custom data': [],
                'delete custom data': [],
            },
            superAdminIds: [1],
            groups: [{ id: 40, name: 'Nutzer', memberIds: [] }],
            groupRoles: [{ id: 400, groupId: 40, isDefault: true }],
        });
        const ids: RightIds = { catalog: await fake.permissionDefinitions(), categories: { settings: 11, access: 12, encryptionSettings: 13, passwordStore: 14 }, usersGroupId: 40, departmentIds: [] };
        const access: AccessV2 = { schema: 2, revision: 1, groups: { users: { groupId: 40, createdBySetup: true }, admins: { groupId: 41, createdBySetup: true } }, machineClients: [] };
        vi.useFakeTimers();
        const apply = vi.spyOn(fake, 'applyPermissions').mockRejectedValueOnce(new CtForbiddenError());
        const run = grantGroup(fake, 'users', access, ids).then(() => 'done', (e: unknown) => e);
        await vi.runAllTimersAsync();
        expect(await run).toBe('done');
        expect(apply).toHaveBeenCalledTimes(2);
        expect(await fake.domainPermissions('group_role', 400)).not.toEqual([]);
    });
});
