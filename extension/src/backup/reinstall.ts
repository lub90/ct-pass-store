/**
 * The rights after a restore (wizard spec 8.2 step 6). A reinstall of the extension gives the module new category IDs
 * and no module rights, while the groups, the persons and the OAuth client with its login right survive. So after the
 * writes the restored `access` is checked: a group whose rights don't read back, or a service user without S1–S4, gets
 * the rights of the table (3.2) again. Only the table's rows are granted (`changesFor`, `save`: adds, never removes).
 */
import type { CtApi } from '@/ct/api';
import type { AccessV2 } from '@/model/schemas';
import { effectiveRightsOf, serviceUserFindings } from '@/setup/check-rights';
import { categoryIds, readBackGroups } from '@/setup/facts';
import { chunked } from '@/setup/group-change';
import { ensureGroup } from '@/setup/provision/groups';
import { withRightsRetry } from '@/setup/provision/retry';
import { changesFor, type RightIds } from '@/setup/rights';

export type GroupRole = 'users' | 'admins';
const ROLES: readonly GroupRole[] = ['users', 'admins'];

/** A group's rights didn't read back after the grant (waits for ChurchTools' rights cache included). Names rights only. */
export class GroupRightsNotEffectiveError extends Error {
    role: GroupRole;
    rights: string[];
    constructor(role: GroupRole, rights: string[]) {
        super(`The rights of the ${role} group are not effective: ${rights.join(', ')}`);
        this.name = 'GroupRightsNotEffectiveError';
        this.role = role;
        this.rights = rights;
    }
}

/**
 * The instance's IDs for the table: the four categories (fresh, after the restore created them), every department
 * (S4 `view alldata`) and the users group of the restored `access` (A5). No OAuth client: its login right survives a
 * reinstall, and the group rows are granted without it (as the setup's group step does).
 */
export async function restoreRightIds(ct: CtApi, moduleId: number, access: AccessV2): Promise<RightIds> {
    return {
        catalog: await ct.permissionDefinitions(),
        categories: await categoryIds(ct, moduleId),
        departmentIds: (await ct.personMasterdata()).departments.map((d) => d.id),
        usersGroupId: access.groups.users.groupId,
    };
}

/** The roles whose group doesn't hold its rights (read back from ChurchTools, rules 1 and 5 of the rights check). */
export async function groupsMissingRights(ct: CtApi, ids: RightIds, access: AccessV2): Promise<GroupRole[]> {
    const problems = await readBackGroups(ct, ids, access.groups);
    return ROLES.filter((role) => problems.some((p) => p.role === role));
}

/** The group rows of the table on every role of the group, in bulk calls of at most 100 changes (one call in practice). */
export async function grantGroup(ct: CtApi, role: GroupRole, access: AccessV2, ids: RightIds): Promise<void> {
    const { roleIds } = await ensureGroup(ct, { kind: 'existing', groupId: access.groups[role].groupId }, []);
    const target = { kind: 'group' as const, roleIds };
    const changes = role === 'users' ? changesFor('users', target, ids, { without: 'oauthClient' }) : changesFor('admins', target, ids, { without: 'oauthClient' });
    for (const chunk of chunked(changes)) await withRightsRetry(() => ct.applyPermissions(chunk));
}

/** Reads the groups' rights back, repeated with the waits of ChurchTools' rights cache before it fails. */
export async function readBackGroupRights(ct: CtApi, ids: RightIds, access: AccessV2): Promise<void> {
    await withRightsRetry(
        async () => {
            const [problem] = await readBackGroups(ct, ids, access.groups);
            if (problem) throw new GroupRightsNotEffectiveError(problem.role, problem.rights);
        },
        undefined,
        (error) => error instanceof GroupRightsNotEffectiveError,
    );
}

/**
 * Whether the person lacks any of S1–S4 (rule 1), read from their effective rights. Rights the backend refuses aren't
 * looked at here: `grantServiceUser` refuses such a person before any grant. A deleted person passes the `404` on.
 */
export async function serviceUserMissingRights(ct: CtApi, personId: number, ids: RightIds): Promise<boolean> {
    const rights = effectiveRightsOf(await ct.permissionOrigins(personId));
    return serviceUserFindings({ personId, createdBySetup: true, rights }, ids).some((f) => f.level === 'fail' && f.rule === 1);
}
