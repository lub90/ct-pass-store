import type { CtApi } from 'ct-utils';
import { withRightsRetry } from './retry';

/** New groups are teams (group type 2), active (status 1, set by `createGroup`). */
export const TEAM_GROUP_TYPE = 2;

export type GroupChoice = { kind: 'new'; name: string } | { kind: 'existing'; groupId: number };

/** A group has no role, so no right can be granted to it. */
export class GroupWithoutRolesError extends Error {
    constructor(groupId: number) {
        super(`Group ${groupId} has no role to grant rights to`);
        this.name = 'GroupWithoutRolesError';
    }
}

/**
 * Creates the group or checks the chosen one (wizard spec 5, step 5) and returns the roles that rights go to.
 * A new group gets each of `members` with the group type's default role: without a role even its members can't read
 * it. An existing group is used as it is (members, status and type unchanged). `onCreated` gets the new group's ID
 * right after it exists, before the members are added, so a failed run can still name it (created-objects list).
 */
export async function ensureGroup(
    ct: CtApi,
    choice: GroupChoice,
    members: number[],
    onCreated?: (groupId: number) => void,
): Promise<{ groupId: number; createdBySetup: boolean; roleIds: number[] }> {
    let groupId: number;
    if (choice.kind === 'existing') {
        groupId = choice.groupId;
    } else {
        const name = choice.name.trim();
        if (name === '') throw new Error('A new group needs a name');
        const role = await ct.defaultRole(TEAM_GROUP_TYPE);
        groupId = await ct.createGroup(name, TEAM_GROUP_TYPE);
        onCreated?.(groupId);
        for (const personId of new Set(members)) await ct.addMember(groupId, personId, role);
    }
    // Rights are cached for a few seconds: a group just created may not be readable yet (403).
    const roleIds = (await withRightsRetry(() => ct.groupRoles(groupId))).map((r) => r.id);
    if (roleIds.length === 0) throw new GroupWithoutRolesError(groupId);
    return { groupId, createdBySetup: choice.kind === 'new', roleIds };
}
