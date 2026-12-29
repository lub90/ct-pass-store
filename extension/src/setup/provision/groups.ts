import { ensureGroup as ensureCtGroup, type CtApi, type GroupChoice } from 'ct-utils';

/** New groups are teams (group type 2), active (status 1, set by `createGroup`). */
export const TEAM_GROUP_TYPE = 2;

/**
 * `ensureGroup` of ct-utils for this extension's groups (wizard spec 5, step 5): a new group is a team with `members`,
 * an existing one is used as it is. `createdBySetup` is the name `access` stores for "this run created it".
 * `onCreated` gets the new group's ID right after it exists (created-objects list).
 */
export async function ensureGroup(
    ct: CtApi,
    choice: GroupChoice,
    members: number[],
    onCreated?: (groupId: number) => void,
): Promise<{ groupId: number; createdBySetup: boolean; roleIds: number[] }> {
    const { groupId, created, roleIds } = await ensureCtGroup(ct, choice, { groupTypeId: TEAM_GROUP_TYPE, members, onCreated });
    return { groupId, createdBySetup: created, roleIds };
}
