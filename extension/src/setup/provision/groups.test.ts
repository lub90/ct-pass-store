import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CtForbiddenError, CtHttpError } from '@/ct/errors';
import { createFakeChurchTools } from '@/dev/fake-churchtools';
import { ensureGroup } from './groups';

const OPERATOR = 1;
const EXISTING = 20;

function instance() {
    return createFakeChurchTools({
        moduleKey: 'ctpassstore',
        moduleId: 7,
        currentPersonId: OPERATOR,
        persons: [1, 2, 3, 4].map((id) => ({ id, firstName: `P${id}`, lastName: 'X' })),
        groups: [{ id: EXISTING, name: 'Alt', memberIds: [3] }],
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
        groupRoles: [
            { id: 200, groupId: EXISTING, isDefault: true },
            { id: 201, groupId: EXISTING },
        ],
        groupTypeRoles: [
            { id: 900, groupTypeId: 2 },
            { id: 901, groupTypeId: 2, isDefault: true },
            { id: 950, groupTypeId: 4, isDefault: true },
        ],
        superAdminIds: [OPERATOR],
    });
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('ensureGroup', () => {
    it('a new group gets the default role for every member', async () => {
        const ct = instance();
        const result = await ensureGroup(ct, { kind: 'new', name: 'CtPassStore Nutzer' }, [1, 2, 3]);
        expect(result.createdBySetup).toBe(true);
        expect(ct.memberRoles(result.groupId)).toEqual([
            { personId: 1, roleId: 901 },
            { personId: 2, roleId: 901 },
            { personId: 3, roleId: 901 },
        ]);
        // A team (type 2), active (status 1), named as asked; its roles are the ones rights go to.
        expect(await ct.groupDetails(result.groupId)).toMatchObject({ name: 'CtPassStore Nutzer', groupTypeId: 2, groupStatusId: 1 });
        expect(result.roleIds).toEqual((await ct.groupRoles(result.groupId)).map((r) => r.id));
        expect(result.roleIds).toHaveLength(2);
    });

    it('adds a person listed twice once', async () => {
        const ct = instance();
        const add = vi.spyOn(ct, 'addMember');
        await ensureGroup(ct, { kind: 'new', name: 'G' }, [2, 2, 1]);
        expect(add).toHaveBeenCalledTimes(2);
    });

    it('an existing group is used as is', async () => {
        const ct = instance();
        const create = vi.spyOn(ct, 'createGroup');
        const add = vi.spyOn(ct, 'addMember');
        const result = await ensureGroup(ct, { kind: 'existing', groupId: EXISTING }, [1, 2]);
        expect(result).toEqual({ groupId: EXISTING, createdBySetup: false, roleIds: [200, 201] });
        expect(create).not.toHaveBeenCalled();
        expect(add).not.toHaveBeenCalled();
    });

    it('an existing group that is not there is an error, not a new group', async () => {
        const ct = instance();
        await expect(ensureGroup(ct, { kind: 'existing', groupId: 999 }, [])).rejects.toBeInstanceOf(CtHttpError);
    });

    it('a blank name creates nothing', async () => {
        const ct = instance();
        const create = vi.spyOn(ct, 'createGroup');
        await expect(ensureGroup(ct, { kind: 'new', name: '   ' }, [1])).rejects.toThrow('name');
        expect(create).not.toHaveBeenCalled();
    });

    it('reports the new group before the members are added, so a failed run can name it', async () => {
        const ct = instance();
        vi.spyOn(ct, 'addMember').mockRejectedValue(new CtHttpError(500));
        const onCreated = vi.fn();
        await expect(ensureGroup(ct, { kind: 'new', name: 'G' }, [1], onCreated)).rejects.toBeInstanceOf(CtHttpError);
        expect(onCreated).toHaveBeenCalledTimes(1);
        expect(typeof onCreated.mock.calls[0]![0]).toBe('number');
    });

    it('waits for the roles of a new group to become readable (403 right after creating it)', async () => {
        const ct = instance();
        const roles = vi.spyOn(ct, 'groupRoles').mockRejectedValueOnce(new CtForbiddenError()).mockRejectedValueOnce(new CtForbiddenError());
        const done = ensureGroup(ct, { kind: 'new', name: 'G' }, [1]);
        await vi.advanceTimersByTimeAsync(1000 + 2000);
        const result = await done;
        expect(roles).toHaveBeenCalledTimes(3);
        expect(result.roleIds).toHaveLength(2);
    });

    it('a group without any role cannot get rights: named error', async () => {
        const ct = instance();
        vi.spyOn(ct, 'groupRoles').mockResolvedValue([]);
        await expect(ensureGroup(ct, { kind: 'existing', groupId: EXISTING }, [])).rejects.toThrow('no role');
    });
});
