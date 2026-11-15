/**
 * What ChurchTools has now, for the setup planner (`SetupFacts`, wizard spec 5 rule 1): read on every page change, so a
 * reload or a second tab is the normal path. Display and planning only: every write is checked by ChurchTools.
 */
import { EXTENSION_KEY } from '@/config';
import type { CtApi } from '@/ct/api';
import { CtHttpError } from '@/ct/errors';
import type { Permissions } from '@/ct/types';
import type { AccessV2 } from '@/model/schemas';
import type { ExtensionStore } from '@/store/repository';
import type { SetupFacts } from './plan';
import { checkRights, loadRightsInput } from './check-rights';
import { loadOperatorStatus, type OperatorStatus } from './provision/operator';
import { CATEGORY_NAMES, rowsFor, type CategoryName, type RightIds } from './rights';

export interface SetupContext {
    moduleId: number;
    me: { id: number; name: string };
}

/** The extension's module isn't in ChurchTools (the extension isn't installed as a custom module). */
export class ModuleMissingError extends Error {
    constructor() {
        super(`The custom module "${EXTENSION_KEY}" was not found`);
        this.name = 'ModuleMissingError';
    }
}

export async function loadContext(ct: CtApi): Promise<SetupContext> {
    const [who, moduleId] = await Promise.all([ct.whoami(), ct.moduleId(EXTENSION_KEY)]);
    if (moduleId === null) throw new ModuleMissingError();
    return { moduleId, me: { id: who.id, name: `${who.firstName} ${who.lastName}`.trim() } };
}

/** The IDs of all four categories (read fresh before a write step); one missing is an error. */
export async function categoryIds(ct: CtApi, moduleId: number): Promise<Record<CategoryName, number>> {
    const listed = await ct.categories(moduleId);
    const ids = {} as Record<CategoryName, number>;
    for (const name of CATEGORY_NAMES) {
        const id = listed.find((c) => c.name === name)?.id;
        if (id === undefined) throw new Error(`Category ${name} is missing`);
        ids[name] = id;
    }
    return ids;
}

/** The operator check (W3) with fresh rights: at the start and before every write step (wizard spec 3.1 rule 5). */
export async function loadOperator(ct: CtApi, me: number): Promise<OperatorStatus> {
    return loadOperatorStatus(ct, me, await ct.globalPermissions());
}

/** The O1 rights on a category (`view custom category` … `delete custom data`), as the effective rights list them. */
const O1_KEYS = rowsFor('operator').map((row) => row.key as keyof Permissions);
const holdsO1 = (permissions: Permissions, categoryId: number): boolean =>
    O1_KEYS.every((key) => {
        const ids = permissions[key];
        return Array.isArray(ids) && ids.includes(categoryId);
    });

const gone = (error: unknown): boolean => error instanceof CtHttpError && error.status === 404;

/** The IDs of `ids` for which `exists` answers; a 404 is "gone", any other error is the caller's. */
async function existing(ids: number[], exists: (id: number) => Promise<unknown>): Promise<number[]> {
    const found: number[] = [];
    for (const id of ids) {
        try {
            await exists(id);
            found.push(id);
        } catch (error) {
            if (!gone(error)) throw error;
        }
    }
    return found;
}

/** A group role whose rights didn't read back: the group's role in the setup and the rights (or check) missing. */
export interface GroupRightsProblem {
    role: 'users' | 'admins';
    rights: string[];
}

/**
 * Reads the groups' rights back (`bulk` answers 204 for IDs it ignores, so only this proves a grant): a right of the
 * table missing on a role, a group gone or inactive, or roles that can't be read. The login right (U3) can't be checked
 * before the OAuth client exists and is left to step 7. Empty: both groups hold their rights.
 */
export async function readBackGroups(ct: CtApi, ids: RightIds, groups: AccessV2['groups']): Promise<GroupRightsProblem[]> {
    const findings = checkRights(await loadRightsInput(ct, { ...ids, usersGroupId: groups.users.groupId }, { schema: 2, revision: 1, groups, machineClients: [] }));
    const problems: GroupRightsProblem[] = [];
    for (const role of ['users', 'admins'] as const) {
        const bad = findings.filter((f) => f.holder === role && ((f.level === 'fail' && (f.rule === 1 || f.rule === 5)) || f.detail === 'rightsCheck.unverifiedRoles'));
        if (bad.length > 0) problems.push({ role, rights: [...new Set(bad.map((f) => f.right || f.detail))] });
    }
    return problems;
}

/**
 * A category counts as there only when it exists **and** the operator holds O1 on it: an earlier run interrupted
 * between creating and granting is repeated (`ensureCategories` reuses what exists), so the later pages can read and
 * write every category.
 */
export async function loadFacts(ct: CtApi, store: ExtensionStore, context: SetupContext): Promise<SetupFacts> {
    const [permissions, listed] = await Promise.all([ct.globalPermissions(), ct.categories(context.moduleId)]);
    const operator = await loadOperatorStatus(ct, context.me.id, permissions);
    const ids: Partial<Record<CategoryName, number>> = {};
    for (const name of CATEGORY_NAMES) {
        const id = listed.find((c) => c.name === name)?.id;
        if (id !== undefined && holdsO1(permissions, id)) ids[name] = id;
    }
    const categories = Object.fromEntries(CATEGORY_NAMES.map((name) => [name, ids[name] !== undefined])) as Record<CategoryName, boolean>;

    const publicKey = ids.encryptionSettings !== undefined && (await ct.values(context.moduleId, ids.encryptionSettings)).length > 0;
    let access: AccessV2 | null = null;
    if (ids.access !== undefined) {
        const read = await store.readAccess();
        if (read.state === 'ok') access = read.value;
    }
    let settings: SetupFacts['settings'] = null;
    if (ids.settings !== undefined) {
        const read = await store.readSettings();
        if (read.state === 'ok') {
            settings = {};
            if (read.value.oauthClientId !== undefined) settings.oauthClientId = read.value.oauthClientId;
            if (read.value.backendUrl !== undefined) settings.backendUrl = read.value.backendUrl;
        }
    }
    const groupIds = access ? [...new Set([access.groups.users.groupId, access.groups.admins.groupId])] : [];
    const personIds = access?.serviceUser ? [access.serviceUser.personId] : [];
    const existingGroupIds = await existing(groupIds, (id) => ct.groupDetails(id));
    // Ruling W19, like O1 for the categories: stored groups count only with their rights read back.
    let groupRightsOk = false;
    const all = CATEGORY_NAMES.every((name) => ids[name] !== undefined);
    if (access && all && groupIds.every((id) => existingGroupIds.includes(id))) {
        const rightIds: RightIds = { catalog: await ct.permissionDefinitions(), categories: ids as Record<CategoryName, number>, departmentIds: [] };
        groupRightsOk = (await readBackGroups(ct, rightIds, access.groups)).length === 0;
    }
    return {
        operator,
        categories,
        publicKey,
        access,
        existingGroupIds,
        groupRightsOk,
        existingPersonIds: await existing(personIds, (id) => ct.personCmsUserId(id)),
        settings,
    };
}
