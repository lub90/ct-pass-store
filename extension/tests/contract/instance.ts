import { CtValidationError, type CtApi, type CtCategory } from 'ct-utils';
import { tempLabel } from 'ct-utils/testing';
import { EXTENSION_KEY } from '@/config';
import { createBackendOAuthClient } from '@/setup/provision/oauth-client';
import type { Cleanup } from './cleanup';
import { CtSession, ctApiFor, dataOf, listOf } from './ct-session';
import { redactBody } from './redact';
import type { ContractEnv, FixtureUser } from './setup';

/** Every temporary object of the contract layer carries this name, so a crashed run's leftovers can be found. */
export const TEMP_NAME = tempLabel(EXTENSION_KEY);

/** The first name of the persons the contract cases create (their `tempName`); last name `TEMP_NAME`. */
export const TEMP_PERSON_FIRST_NAME = 'CtPassStore';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function adminSession(env: ContractEnv): Promise<CtSession> {
    return new CtSession(env).login(env.admin);
}

/** Groups named `TEMP_NAME` (left by crashed runs). */
async function staleGroups(admin: CtSession): Promise<number[]> {
    const a = await admin.ok('GET', `/groups?query=${encodeURIComponent(TEMP_NAME)}&limit=100`);
    return listOf(a)
        .filter((g) => g.name === TEMP_NAME)
        .map((g) => Number(g.id));
}

export async function deleteGroup(admin: CtSession, id: number): Promise<void> {
    await admin.ok('DELETE', `/groups/${id}`, { csrf: true });
    const after = await admin.request('GET', `/groups/${id}`);
    if (after.status !== 404) throw new Error(`group ${id} still answers ${after.status} after DELETE`);
}

export async function removeStaleGroups(admin: CtSession): Promise<void> {
    for (const id of await staleGroups(admin)) await deleteGroup(admin, id);
}

/** Deletes a person; one that is already gone (`404`) counts as deleted, an archived one may have to be brought back first. */
export async function deletePerson(admin: CtSession, id: number): Promise<void> {
    const remove = () => admin.request('DELETE', `/persons/${id}`, { csrf: true });
    let a = await remove();
    if (a.status !== 204 && a.status !== 404) {
        await admin.request('POST', `/persons/${id}/unarchive`, { csrf: true });
        a = await remove();
    }
    if (a.status !== 204 && a.status !== 404) throw new Error(`DELETE person ${id} answered ${a.status}`);
}

/** Persons with the last name `TEMP_NAME` (left by crashed runs of the person cases), archived ones too, are deleted. */
export async function removeStalePersons(admin: CtSession): Promise<void> {
    for (const archived of ['', '&is_archived=true']) {
        const a = await admin.ok('GET', `/persons?lastName=${encodeURIComponent(TEMP_NAME)}&limit=100${archived}`);
        for (const p of listOf(a).filter((x) => x.lastName === TEMP_NAME && x.firstName === TEMP_PERSON_FIRST_NAME)) await deletePerson(admin, Number(p.id));
    }
}

/** A new person named like every temporary person (`statusId`: the first status by default), removed by `cleanup`; the privacy fields only when the instance asks for them. */
export async function createTempPerson(api: CtApi, admin: CtSession, cleanup: Cleanup, statusId?: number): Promise<number> {
    const { statuses, departments, campuses } = await api.personMasterdata();
    const person = {
        firstName: TEMP_PERSON_FIRST_NAME,
        lastName: TEMP_NAME,
        cmsUserId: `ctpassstore-contract-${Date.now()}`,
        statusId: statusId ?? statuses[0]!.id,
        departmentIds: [departments[0]!.id],
        campusId: campuses[0]!.id,
    };
    const id = await api.createPerson(person).catch((error: unknown) => {
        if (!(error instanceof CtValidationError)) throw error;
        const first = (fieldId: string) => error.fields.find((f) => f.fieldId === fieldId)?.validOptions[0];
        const typeId = first('privacyPolicyAgreementTypeId');
        const whoId = first('privacyPolicyAgreementWhoId');
        if (typeId === undefined || whoId === undefined) throw error;
        return api.createPerson({ ...person, privacy: { typeId, whoId, date: new Date().toISOString().slice(0, 10) } });
    });
    cleanup.add(`temporary person ${id} deleted`, () => deletePerson(admin, id));
    return id;
}

/** Archives a person and checks it: ChurchTools refuses to add an archived person to a group, so add first, then archive. */
export async function archivePerson(admin: CtSession, id: number): Promise<void> {
    await admin.ok('POST', `/persons/${id}/archive`, { csrf: true });
    if (dataOf(await admin.ok('GET', `/persons/${id}`)).isArchived !== true) throw new Error(`person ${id} is not archived after the archive call`);
}

/**
 * The categories the status cases may grant a view right on (to every person of a status, briefly): never a secret one
 * (`passwordStore`, `encryptionSettings`, by name or shorty), `settings` and `setupCompleted` first (they exist on the
 * old-layout test instance), at most two.
 */
export function statusCategoryIds(categories: CtCategory[]): number[] {
    const is = (c: CtCategory, v: string) => c.name.toLowerCase() === v || c.shorty.toLowerCase() === v;
    const safe = categories.filter((c) => !is(c, 'passwordstore') && !is(c, 'encryptionsettings'));
    const rank = (c: CtCategory) => (is(c, 'settings') ? 0 : is(c, 'setupcompleted') ? 1 : 2);
    return [...safe].sort((x, y) => rank(x) - rank(y)).slice(0, 2).map((c) => c.id);
}

/** The category the provisioning case creates; one left by a crashed run is removed first (also `TEMP_ACCESS_CATEGORY`). */
export const TEMP_CATEGORY = 'ctpassstore extension contract test category';

/** The category the full setup run creates in place of `access` (a real one is hidden from it); see `ct.contract.test.ts`. */
export const TEMP_ACCESS_CATEGORY = 'ctpassstore extension contract test access';

export async function removeStaleCategories(admin: CtSession, moduleId: number): Promise<void> {
    const path = `/custommodules/${moduleId}/customdatacategories`;
    const stale = (name: unknown) => name === TEMP_CATEGORY || name === TEMP_ACCESS_CATEGORY;
    for (const c of listOf(await admin.ok('GET', path)).filter((x) => stale(x.name))) await admin.ok('DELETE', `${path}/${String(c.id)}`, { csrf: true });
}

/**
 * A temporary group of `groupTypeId` with the given members (status per person, the type's default role), removed by
 * `cleanup`. Measured: a membership needs a role, or not even the members can read the group.
 */
export async function createTempGroup(admin: CtSession, cleanup: Cleanup, groupTypeId: number, members: [personId: number, status: string][]): Promise<number> {
    const roles = listOf(await admin.ok('GET', '/group/roles'));
    const role = roles.find((r) => r.groupTypeId === groupTypeId && r.isDefault === true)?.id;
    if (typeof role !== 'number') throw new Error(`group type ${groupTypeId} has no default role`);
    const created = await admin.ok('POST', '/groups', { json: { name: TEMP_NAME, groupTypeId, groupStatusId: 1, force: true }, csrf: true });
    const id = Number(dataOf(created).id);
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error('creating the temporary group gave no id');
    cleanup.add(`temporary group ${id} deleted`, () => deleteGroup(admin, id));
    for (const [personId, groupMemberStatus] of members) {
        await admin.ok('PUT', `/groups/${id}/members/${personId}`, { json: { groupMemberStatus, groupTypeRoleId: role }, csrf: true });
    }
    return id;
}

/** Waits until `read` resolves without throwing (ChurchTools caches rights briefly), at most `seconds`. */
export async function eventually<T>(read: () => Promise<T>, seconds = 30): Promise<T> {
    let last: unknown;
    for (let i = 0; i < seconds; i++) {
        try {
            return await read();
        } catch (e) {
            last = e;
            await sleep(1000);
        }
    }
    throw last;
}

export interface TempOAuthClient {
    identifier: string;
    secret: string;
    numericId: number;
    redirectUri: string;
}

async function oauthClients(admin: CtSession): Promise<Record<string, unknown>[]> {
    return listOf(await admin.ok('GET', '/oauthclients'));
}

/** Deletes an OAuth client; anything but a 2xx answer, or the client still listed afterwards, fails. */
export async function deleteOAuthClient(admin: CtSession, identifier: string): Promise<void> {
    await admin.ok('DELETE', `/oauthclients/${encodeURIComponent(identifier)}`, { csrf: true });
    if ((await oauthClients(admin)).some((c) => c.identifier === identifier)) throw new Error('the temporary OAuth client is still listed after DELETE');
}

/**
 * The cleanup step of a temporary OAuth client: like `deleteOAuthClient`, but one that is already gone (`404` and no
 * longer listed) counts as deleted, because a case may delete it itself (`oauth-revocation.contract.test.ts`).
 */
export async function removeOAuthClient(admin: CtSession, identifier: string): Promise<void> {
    const a = await admin.request('DELETE', `/oauthclients/${encodeURIComponent(identifier)}`, { csrf: true });
    if ((a.status < 200 || a.status >= 300) && a.status !== 404) throw new Error(`DELETE of the temporary OAuth client answered ${a.status}: ${redactBody(a.text)}`);
    if ((await oauthClients(admin)).some((c) => c.identifier === identifier)) throw new Error('the temporary OAuth client is still listed after DELETE');
}

/** The auth id of „login to external system“, from the rights catalog (`permissionDefinitions`, REST only). */
async function loginAuthId(env: ContractEnv, admin: CtSession): Promise<number> {
    const catalog = await ctApiFor(env, { jar: admin.jar }).permissionDefinitions();
    const authId = catalog.get('churchcore:login to external system');
    if (authId === undefined) throw new Error('no auth id for "login to external system" in the rights catalog');
    return authId;
}

/**
 * A confidential OAuth client with the extension's deep redirect URI, removed by `cleanup`. The secret stays in memory.
 * Clients named `TEMP_NAME` (or `TEMP_NAME 2`) left by a crashed run are removed first, after `user`'s login right for each of them
 * (the right is granted for nothing else, so this removes only what such a run left).
 */
export async function createTempOAuthClient(env: ContractEnv, admin: CtSession, cleanup: Cleanup, user: FixtureUser): Promise<TempOAuthClient> {
    // `TEMP_NAME 2`: the second client of the login save-adds case (src/setup/ct-contract-cases.ts; client names are unique).
    const stale = (await oauthClients(admin)).filter((c) => (c.name === TEMP_NAME || c.name === `${TEMP_NAME} 2`) && typeof c.identifier === 'string');
    if (stale.length > 0) {
        const authId = await loginAuthId(env, admin);
        for (const c of stale) {
            const revoke = await admin.request('DELETE', `/permissions/person/${user.id}`, { json: { authId, dataId: [Number(c.id)] }, csrf: true });
            if (revoke.status >= 500) throw new Error(`removing the login right for a stale client answered ${revoke.status}`);
            await deleteOAuthClient(admin, c.identifier as string);
        }
    }
    const redirectUri = `${env.root}/ccm/ctpassstore/auth/callback`;
    // The wizard's own module creates the client (the same call as the wizard), under the contract layer's name.
    const api = ctApiFor(env, { jar: admin.jar });
    const created = await createBackendOAuthClient(api, env.root, { name: TEMP_NAME });
    // Registered right after the create, before anything else can fail.
    cleanup.add('temporary OAuth client deleted (or already gone)', () => removeOAuthClient(admin, created.identifier));
    return { identifier: created.identifier, secret: created.secret, numericId: created.id, redirectUri };
}

/** The person's own (not inherited) grants as sorted "authId:dataId" strings. */
async function grants(admin: CtSession, personId: number): Promise<string[]> {
    const list = listOf(await admin.ok('GET', `/permissions/person/${personId}`));
    return list
        .filter((e) => e.isInherited === false)
        .map((e) => `${String(e.authId)}:${String(e.dataId)}`)
        .sort();
}

/**
 * Grants `user` "login to external system" for the temporary client only (maintainer-approved). `PUT` adds to the
 * person's list for that right; `cleanup` removes exactly this entry with `DELETE` and the same body and then checks
 * that all of the person's own grants are as before.
 */
export async function grantLoginRight(env: ContractEnv, admin: CtSession, cleanup: Cleanup, user: FixtureUser, client: TempOAuthClient): Promise<void> {
    const authId = await loginAuthId(env, admin);
    const before = await grants(admin, user.id);
    const body = { authId, dataId: [client.numericId] };
    cleanup.add(`login right of person ${user.id} for the temporary client removed, own grants as before`, async () => {
        await admin.ok('DELETE', `/permissions/person/${user.id}`, { json: body, csrf: true });
        const now = await grants(admin, user.id);
        if (JSON.stringify(now) !== JSON.stringify(before)) throw new Error(`the permissions of person ${user.id} differ from the start`);
    });
    await admin.ok('PUT', `/permissions/person/${user.id}`, { json: body, csrf: true });

    const session = await new CtSession(env).login(user);
    await eventually(async () => {
        const ids = (dataOf(await session.ok('GET', '/permissions/global')).churchcore as Record<string, unknown> | undefined)?.['login to external system'];
        if (!Array.isArray(ids) || !ids.includes(client.numericId)) throw new Error('The login right for the temporary client did not show up in /permissions/global after 30 s.');
    });
}
