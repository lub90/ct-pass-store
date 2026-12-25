import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CtApi, DomainRight, PermissionChange } from 'ct-utils';
import { defineCtContract, type CtContractSubject } from 'ct-utils/testing';
import { EXTENSION_KEY } from '@/config';
import { collectBackup } from '@/backup/collect';
import { readBackup } from '@/backup/format';
import { loadContext, loadOperator, readBackGroups } from '@/setup/facts';
import { defineAppCtContract } from '@/setup/ct-contract-cases';
import { ensureCategories, grantOperator } from '@/setup/provision/categories';
import { ensureGroup } from '@/setup/provision/groups';
import { createBackendOAuthClient, deleteBackendOAuthClient, grantLogin } from '@/setup/provision/oauth-client';
import { generateServicePassword } from '@/setup/provision/password';
import { ensureServiceUser, grantServiceUser, serviceUserForm, setServicePassword } from '@/setup/provision/service-user';
import { changesFor, CATEGORY_NAMES, OWN_DATA_LEVEL, rowsFor, authIdOf, type RightIds } from '@/setup/rights';
import { CtSession, ctApiFor, dataOf, listOf } from './ct-session';
import { Cleanup } from './cleanup';
import { adminSession, archivePerson, createTempGroup, createTempPerson, deleteGroup, deletePerson, eventually, removeStaleCategories, removeStaleGroups, removeStalePersons, statusCategoryIds, TEMP_ACCESS_CATEGORY, TEMP_NAME, TEMP_PERSON_FIRST_NAME } from './instance';
import { record } from './record';
import { contractEnv } from './setup';

/**
 * The shared ChurchTools cases (ct-utils' `defineCtContract`) and the app's own (`src/setup/ct-contract-cases.ts`)
 * against the real test instance.
 *
 * - The subject is the service user of `CT_API_TOKEN`, through the app's real `CtApi` with `Authorization: Login`
 *   and no cookies (as the real-mode dev proxy sends it). Writes go to `passwordStore` (found by name, the only
 *   category it may write) and are removed in `finally`.
 * - Two temporary groups (named `TEMP_NAME`, deleted in `afterAll`): a team with the service user, the normal test
 *   user, a `waiting` member and a temporary person archived after joining (the exclusion rule on real data), and a distribution list without
 *   the service user (the forbidden case).
 * - `limited`: the normal test user's session (fixture login): `view` on the extension, no category rights.
 * - `readOnly` is not offered: no test user may read the categories without also writing them, so that case is
 *   skipped here and runs against the fake only.
 */
const env = contractEnv();

/** The only category the service user may write; every probe goes there, found by name. */
async function passwordStore() {
    const service = ctApiFor(env, { loginToken: env.apiToken });
    const moduleId = (await service.moduleId('ctpassstore')) as number;
    const category = (await service.categories(moduleId)).find((c) => c.name === 'passwordStore');
    if (!category) throw new Error('the service user sees no passwordStore category');
    return { moduleId, categoryId: category.id };
}
const cleanup = new Cleanup();
let subject: CtContractSubject | null = null;

beforeAll(async () => {
    const admin = await adminSession(env);
    try {
        await removeStaleGroups(admin);
        await removeStalePersons(admin);
        await removeStaleCategories(admin, ((await ctApiFor(env, { jar: admin.jar }).moduleId('ctpassstore')) as number));
        const service = ctApiFor(env, { loginToken: env.apiToken });
        const me = await service.whoami();
        // Rights cases: the admin grants `normal` (who holds no right on the category) one right on `passwordStore`;
        // every grant is registered in the cleanup list before it is written.
        const adminApi = ctApiFor(env, { jar: admin.jar });
        const archivedMemberId = await createTempPerson(adminApi, admin, cleanup);
        const known = await createTempGroup(admin, cleanup, 2, [
            [me.id, 'active'],
            [env.normal.id, 'active'],
            [env.persons.active, 'waiting'],
            [archivedMemberId, 'active'],
        ]);
        await archivePerson(admin, archivedMemberId);
        const foreign = await createTempGroup(admin, cleanup, 4, [[env.normal.id, 'active']]);
        // Rights and memberships may take a moment to show.
        await eventually(() => service.group(known));
        const limitedSession = await new CtSession(env).login(env.normal);
        subject = {
            ...service,
            knownPersonId: env.normal.id,
            knownGroupId: known,
            foreignGroupId: foreign,
            moduleKey: EXTENSION_KEY,
            tempName: TEMP_PERSON_FIRST_NAME,
            anonymous: async () => ctApiFor(env, null),
            limited: async () => ctApiFor(env, { jar: limitedSession.jar }),
            inactiveMemberId: env.persons.active,
            archivedMemberId,
            writeCategoryId: (await passwordStore()).categoryId,
            provision: {
                adminId: env.admin.id,
                removeCategory: async (moduleId, categoryId) => {
                    await admin.ok('DELETE', `/custommodules/${moduleId}/customdatacategories/${categoryId}`, { csrf: true });
                },
                removeGroup: (groupId) => deleteGroup(admin, groupId),
                removePerson: (personId) => deletePerson(admin, personId),
            },
            rights: {
                admin: adminApi,
                personId: env.normal.id,
                personApi: async () => ctApiFor(env, { jar: limitedSession.jar }),
                categoryId: (await passwordStore()).categoryId,
                undo: (label, run) => cleanup.add(label, run),
                groupRoleIds: listOf(await admin.ok('GET', `/groups/${known}/roles`)).map((r) => Number(r.id)),
                memberId: env.normal.id,
                statusCategoryIds: statusCategoryIds(await adminApi.categories((await adminApi.moduleId(EXTENSION_KEY)) as number)),
            },
        };
    } catch (e) {
        await cleanup.runAll().catch(() => undefined);
        throw e;
    }
});

afterAll(async () => {
    await cleanup.runAll();
});

async function realSubject(): Promise<CtContractSubject> {
    if (!subject) throw new Error('the contract subject was not set up');
    return subject;
}

defineCtContract('real test instance', realSubject);
defineAppCtContract('real test instance', realSubject);

describe('ChurchTools, measured on the test instance', () => {
    it('REST writes with a login token need neither a session cookie nor a valid CSRF token', async () => {
        // The real-mode dev proxy drops the browser's cookies and adds the login token.
        const { moduleId, categoryId } = await passwordStore();
        // 1. Through the app's client: it loads a CSRF token (setLoadCSRFForAPI) but never sends a cookie.
        const sent: Record<string, unknown>[] = [];
        const viaClient = ctApiFor(env, { loginToken: env.apiToken }, undefined, (headers) => void sent.push(headers));
        const created = await viaClient.createValue(moduleId, categoryId, '{"probe":"cookieless"}');
        try {
            expect((await viaClient.updateValue(moduleId, categoryId, created.id, '{"probe":"cookieless-2"}')).value).toBe('{"probe":"cookieless-2"}');
        } finally {
            await viaClient.deleteValue(moduleId, categoryId, created.id);
        }
        expect(sent.length).toBeGreaterThanOrEqual(3);
        for (const headers of sent) expect(Object.keys(headers).map((k) => k.toLowerCase())).not.toContain('cookie');
        // 2. By hand, without a CSRF token and with a bogus one.
        const path = `/custommodules/${moduleId}/customdatacategories/${categoryId}/customdatavalues`;
        for (const csrf of [undefined, 'not-a-csrf-token']) {
            const send = (method: string, p: string, value?: string) =>
                fetch(`${env.apiUrl}${p}`, {
                    method,
                    headers: { Accept: 'application/json', Authorization: `Login ${env.apiToken}`, 'Content-Type': 'application/json', ...(csrf ? { 'CSRF-Token': csrf } : {}) },
                    body: value === undefined ? undefined : JSON.stringify({ value }),
                });
            const answer = await send('POST', path, '{"probe":"cookieless"}');
            const id = Number(((await answer.json()) as { data?: { id?: unknown } }).data?.id);
            try {
                expect(answer.status, String(csrf)).toBe(201);
                expect((await send('PUT', `${path}/${id}`, '{"probe":"cookieless-2"}')).status).toBe(200);
            } finally {
                if (Number.isSafeInteger(id)) expect((await send('DELETE', `${path}/${id}`)).status).toBe(204);
            }
        }
    });

    it('records the raw shapes the fake is built on (only with CT_CONTRACT_RECORD=1, sanitized)', async () => {
        const session = new CtSession(env, env.apiToken);
        const whoami = await session.ok('GET', '/whoami');
        expect(typeof dataOf(whoami).id).toBe('number');
        record(env, 'ct-whoami', whoami.json);
        const permissions = await session.ok('GET', '/permissions/global');
        expect(typeof (dataOf(permissions).ctpassstore as Record<string, unknown>).view).toBe('boolean');
        record(env, 'ct-permissions-global-ctpassstore', (permissions.json as { data: Record<string, unknown> }).data.ctpassstore);
        const groupId = subject!.knownGroupId;
        const members = await session.ok('GET', `/groups/${groupId}/members?limit=100`);
        const ids = listOf(members).map((m) => m.personId);
        expect(ids).toEqual(expect.arrayContaining([env.normal.id]));
        for (const id of ids) expect(typeof id).toBe('number');
        record(env, 'ct-group-members', members.json);
        const anonymous = await new CtSession(env).request('GET', '/whoami');
        record(env, 'ct-whoami-anonymous', { status: anonymous.status, body: anonymous.json });
    });
});

/** Every change of `changes` as a `delete` of exactly its selection (or the flag). */
const undoChanges = (changes: PermissionChange[]): PermissionChange[] => changes.map((c) => ({ ...c, operation: 'delete' as const }));

/** A person's own grants of `authIds`, sorted, to compare before and after. */
async function ownGrants(api: CtApi, personId: number, authIds: number[]): Promise<string> {
    const rows = (await api.domainPermissions('person', personId)).filter((r) => authIds.includes(r.authId));
    return JSON.stringify(rows.map((r) => [r.authId, [...(r.dataId ?? [])].sort((a, b) => a - b)]).sort());
}

/**
 * The setup wizard's ChurchTools side (wizard spec 5, steps 1, 3 and 5–7) in one run on the test instance, with the
 * wizard's own provisioning calls, on throwaway objects only: two groups and an OAuth client named `TEMP_NAME`, a new
 * service user person, a throwaway category standing in for `access`, and the operator's (the admin fixture's) own
 * grants, restored to what they were. Everything is undone last-in first-out, also when a step fails. Never written:
 * a real category, any value (`settings`, `access`, the key), and `POST /v1/setup` (no backend is set up against a
 * real host).
 */
describe('the setup wizard against the test instance (throwaway objects)', () => {
    it('operator check, categories, groups with their rights, service user, OAuth client with the login right', { timeout: 600_000 }, async () => {
        const admin = await adminSession(env);
        const api = ctApiFor(env, { jar: admin.jar });
        const undo = new Cleanup();
        /**
         * The run never adds a real category: a real `access` (missing in the old layout) is hidden from the wizard's
         * calls, which create a throwaway category instead (`TEMP_ACCESS_CATEGORY`, shown to them as `access`), deleted at
         * the end; any other create is refused.
         */
        const asAccess = <T extends { name: string }>(c: T): T => (c.name === TEMP_ACCESS_CATEGORY ? { ...c, name: 'access' } : c);
        const ct: CtApi = {
            ...api,
            categories: async (moduleId) => (await api.categories(moduleId)).filter((c) => c.name !== 'access').map(asAccess),
            createCategory: async (moduleId, category) => {
                if (category.name !== 'access') throw new Error(`the contract run never creates a real category (${category.name})`);
                const created = await api.createCategory(moduleId, { name: TEMP_ACCESS_CATEGORY, shorty: 'ctpAcc' });
                undo.add(`temporary category ${created.id} deleted (as access)`, async () => {
                    await admin.ok('DELETE', `/custommodules/${moduleId}/customdatacategories/${created.id}`, { csrf: true });
                });
                return asAccess(created);
            },
        };
        /** What the run created, to check after the undo that it is gone. */
        const made: { groups: number[]; person?: number; client?: string } = { groups: [] };
        try {
            // Step 1: the admin fixture is an operator (super admin with view and create custom category).
            const me = await ct.whoami();
            expect((await loadOperator(ct, me.id)).operator).toBe(true);
            const moduleId = (await ct.moduleId('ctpassstore')) as number;
            const catalog = await ct.permissionDefinitions();

            // Step 3: view custom category -1 and O1 for the operator. Their own grants are put back as they were.
            const operatorAuthIds = [...new Set(rowsFor('operator').map((row) => authIdOf(row, catalog)))];
            const before = await ownGrants(ct, me.id, operatorAuthIds);
            const previous = new Map<number, DomainRight>((await ct.domainPermissions('person', me.id)).filter((r) => operatorAuthIds.includes(r.authId)).map((r) => [r.authId, r]));
            undo.add(`person ${me.id}: own category rights as before`, async () => {
                await ct.applyPermissions(
                    operatorAuthIds.flatMap((authId): PermissionChange[] => {
                        const was = previous.get(authId);
                        if (!was) return [{ domainType: 'person', domainId: me.id, operation: 'delete', authId }];
                        // A list right held without a selection can't be written back: left as it is.
                        return was.dataId ? [{ domainType: 'person', domainId: me.id, operation: 'replace', authId, dataId: was.dataId }] : [];
                    }),
                );
                await eventually(async () => expect(await ownGrants(ct, me.id, operatorAuthIds)).toBe(before));
            });
            const { ids: categories, created } = await ensureCategories(ct, moduleId);
            expect(created).toEqual(['access']);
            expect(Object.keys(categories).sort()).toEqual([...CATEGORY_NAMES].sort());
            const departmentIds = (await ct.personMasterdata()).departments.map((d) => d.id);
            const ids: RightIds = { catalog, categories, departmentIds };
            await grantOperator(ct, me.id, ids);

            // Step 5: two new groups, the operator a member of the admins; their rights (without the login right) read back.
            const group = async (role: 'users' | 'admins', usersGroupId?: number) => {
                const result = await ensureGroup(ct, { kind: 'new', name: TEMP_NAME }, role === 'admins' ? [me.id] : [], (groupId) => {
                    made.groups.push(groupId);
                    undo.add(`temporary group ${groupId} deleted`, () => deleteGroup(admin, groupId));
                });
                const changes = changesFor(role, { kind: 'group', roleIds: result.roleIds }, { ...ids, ...(usersGroupId === undefined ? {} : { usersGroupId }) }, { without: 'oauthClient' });
                undo.add(`rights of temporary group ${result.groupId} removed`, () => ct.applyPermissions(undoChanges(changes)));
                await ct.applyPermissions(changes);
                return result;
            };
            const users = await group('users');
            const admins = await group('admins', users.groupId);
            const groups = { users: { groupId: users.groupId, createdBySetup: true }, admins: { groupId: admins.groupId, createdBySetup: true } };
            await eventually(async () => expect(await readBackGroups(ct, { ...ids, departmentIds: [] }, groups)).toEqual([]));

            // Step 6: the service user (a new person, its first free login), S1–S4 read back, the password set.
            const form = serviceUserForm(await ct.personMasterdata());
            const service = await ensureServiceUser(ct, { statusId: form.statuses[0]!.id, departmentId: form.departments[0]!.id, campusId: form.campuses[0]!.id });
            made.person = service.personId;
            undo.add(`temporary service user ${service.personId} deleted`, () => deletePerson(admin, service.personId));
            expect(service.created).toBe(true);
            expect(service.cmsUserId).toMatch(/^ctpassstore-api(-[2-9])?$/);
            const serviceChanges = changesFor('serviceUser', { kind: 'person', personId: service.personId }, ids);
            undo.add(`temporary service user ${service.personId}: S1–S4 removed`, () => ct.applyPermissions(undoChanges(serviceChanges)));
            await grantServiceUser(ct, service.personId, ids);
            const servicePassword = generateServicePassword();
            expect(await setServicePassword(ct, service.personId, servicePassword)).toBe('set');
            // What the backend's setup reads: the service user sees its own login name (S4, own data).
            const serviceSession = await new CtSession(env).login({ id: service.personId, username: service.cmsUserId, pwd: servicePassword });
            await eventually(async () => expect(dataOf(await serviceSession.ok('GET', '/whoami')).cmsUserId).toBe(service.cmsUserId));

            // Step 7: the OAuth client and its login right on every role of both groups, read back.
            // The wizard's real create path: its own name (CtPassStore <date> <time>), found again only by the identifier.
            const client = await createBackendOAuthClient(ct, env.root);
            expect(client.name).toMatch(/^CtPassStore \d{4}-\d{2}-\d{2} \d{2}:\d{2}( \([2-9]\))?$/);
            made.client = client.identifier;
            undo.add('temporary OAuth client deleted', () => deleteBackendOAuthClient(ct, client.identifier));
            const roleIds = [...users.roleIds, ...admins.roleIds];
            const loginAuthId = catalog.get('churchcore:login to external system')!;
            undo.add('login right of the temporary groups removed', () =>
                ct.applyPermissions(roleIds.map((domainId): PermissionChange => ({ domainType: 'group_role', domainId, operation: 'delete', authId: loginAuthId, dataId: [client.id] }))),
            );
            await grantLogin(ct, roleIds, client.id, catalog);
            // No POST /v1/setup: the backend side runs against the sandbox backend only (backend.contract.test.ts).
        } finally {
            await undo.runAll();
        }
        // Undone: the throwaway objects are gone.
        expect(made.groups).toHaveLength(2);
        for (const groupId of made.groups) await expect(ct.groupDetails(groupId)).rejects.toMatchObject({ status: 404 });
        await expect(ct.personCmsUserId(made.person!)).rejects.toMatchObject({ status: 404 });
        expect(await ct.oauthClientNumericId(made.client!)).toBeNull();
    });
});

describe('the own-data level against the test instance', () => {
    it('without „security level view own data“ whoami hides cmsUserId; the level S4 grants shows it', { timeout: 180_000 }, async () => {
        const admin = await adminSession(env);
        const ct = ctApiFor(env, { jar: admin.jar });
        const undo = new Cleanup();
        try {
            const right = { module: 'churchdb', key: 'security level view own data' };
            const authId = authIdOf(right, await ct.permissionDefinitions());
            // The case of the bug: a status that gives no level.
            let statusId: number | undefined;
            for (const { id } of (await ct.personMasterdata()).statuses) {
                if (!(await ct.domainPermissions('status', id)).some((r) => r.authId === authId)) statusId ??= id;
            }
            if (statusId === undefined) throw new Error('Every status gives „security level view own data“; this case needs one that does not');
            const personId = await createTempPerson(ct, admin, undo, statusId);
            const username = await ct.personCmsUserId(personId);
            const pwd = generateServicePassword();
            expect(await setServicePassword(ct, personId, pwd)).toBe('set');
            const session = await new CtSession(env).login({ id: personId, username, pwd });
            const whoami = async () => dataOf(await session.ok('GET', '/whoami'));

            const hidden = await whoami();
            expect(hidden.id).toBe(personId);
            expect(hidden.cmsUserId ?? null).toBeNull();

            const save = (level: number) => ct.applyPermissions([{ domainType: 'person', domainId: personId, operation: 'save', authId, dataId: [level] }]);
            await save(OWN_DATA_LEVEL);
            await eventually(async () => expect((await whoami()).cmsUserId).toBe(username));
            // What `withOwnDataLevel` copies: saves add up, the highest level is effective.
            await save(1);
            const row = (await ct.domainPermissions('person', personId)).find((r) => r.authId === authId);
            expect([...(row?.dataId ?? [])].sort()).toEqual([1, OWN_DATA_LEVEL]);
            expect((await ct.permissionOrigins(personId)).find((o) => o.authId === authId)?.effectiveValue).toEqual([OWN_DATA_LEVEL]);
        } finally {
            await undo.runAll();
        }
    });
});

/**
 * The backup's read (wizard spec 8.1) on the test instance, in whichever layout it has. Read only on values: no value or
 * category is created, changed or deleted. The one write is the operator's own read rights that `collectBackup` adds
 * (`view custom category` all, `view custom data` on the categories; an add-only bulk save); the admin fixture's direct
 * grants of both are snapshotted first and put back exactly (`replace` with the snapshot's IDs, `delete` when the right
 * was absent), last-in first-out, also when the case fails.
 */
describe('the backup against the test instance (read only)', () => {
    it('collectBackup reads the instance into a file readBackup accepts, and the operator\'s rights are put back', { timeout: 300_000 }, async () => {
        const admin = await adminSession(env);
        const ct = ctApiFor(env, { jar: admin.jar });
        const undo = new Cleanup();
        try {
            const me = await ct.whoami();
            const catalog = await ct.permissionDefinitions();
            const authIds = [
                authIdOf({ module: 'ctpassstore', key: 'view custom category' }, catalog),
                authIdOf({ module: 'ctpassstore', key: 'view custom data' }, catalog),
            ];
            const before = await ownGrants(ct, me.id, authIds);
            const previous = new Map<number, DomainRight>((await ct.domainPermissions('person', me.id)).filter((r) => authIds.includes(r.authId)).map((r) => [r.authId, r]));
            // Registered before the grant is written.
            undo.add(`person ${me.id}: own view rights as before the backup read`, async () => {
                await ct.applyPermissions(
                    authIds.flatMap((authId): PermissionChange[] => {
                        const was = previous.get(authId);
                        if (!was) return [{ domainType: 'person', domainId: me.id, operation: 'delete', authId }];
                        // A list right held without a selection can't be written back: left as it is.
                        return was.dataId ? [{ domainType: 'person', domainId: me.id, operation: 'replace', authId, dataId: was.dataId }] : [];
                    }),
                );
                await eventually(async () => expect(await ownGrants(ct, me.id, authIds)).toBe(before));
            });

            // Only the current layout has `access`.
            const names = (await ct.categories((await ct.moduleId(EXTENSION_KEY)) as number)).map((c) => c.name);
            const context = await loadContext(ct);
            const file = await collectBackup(ct, context, me.id, new Date(), env.root);
            expect(file.layout).toBe(names.includes('access') ? 'v2' : 'old');
            const text = JSON.stringify(file);
            const read = readBackup(text);
            expect(read.ok).toBe(true);
            // No secret travels in the file (it holds ciphertexts, the public key and person IDs).
            expect(text).not.toMatch(/PRIVATE KEY/);
        } finally {
            await undo.runAll();
        }
    });
});
