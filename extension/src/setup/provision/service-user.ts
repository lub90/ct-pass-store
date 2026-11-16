import { cmsUserIdTaken, type CtApi } from '@/ct/api';
import { CtValidationError } from '@/ct/errors';
import type { CtMasterdataEntry, CtPersonMasterdata, NewPerson } from '@/ct/types';
import { effectiveRightsOf, serviceUserFindings } from '../check-rights';
import { changesFor, type RightIds } from '../rights';
import { withRightsRetry } from './retry';

/**
 * The service user (wizard spec 5 step 6, W5, W8): the ChurchTools person the backend logs in as. Created once with a
 * login name, granted S1–S4 as a person, and given a generated password. The password passes through
 * `setServicePassword` only: it is never logged, stored or put into an error.
 */

const FIRST_NAME = 'CtPassStore';
const LAST_NAME = 'API';
const LOGIN = 'ctpassstore-api';
/** `ctpassstore-api`, then `ctpassstore-api-2` … `-9`. */
const LOGINS = [LOGIN, ...[2, 3, 4, 5, 6, 7, 8, 9].map((n) => `${LOGIN}-${n}`)];

export interface ServiceUserForm {
    /** The person types of the instance; the operator always picks one (no preselection). */
    statuses: CtMasterdataEntry[];
    departments: CtMasterdataEntry[];
    campuses: CtMasterdataEntry[];
    /** More than one: the operator chooses (no preselection). */
    chooseDepartment: boolean;
    chooseCampus: boolean;
    /** The only department or campus, chosen automatically; `undefined` when the operator chooses. */
    departmentId?: number;
    campusId?: number;
}

export interface ServiceUserChoice {
    statusId: number;
    departmentId: number;
    campusId: number;
}

/** What the service-user page offers: department and campus are chosen automatically when there is only one. */
export function serviceUserForm(masterdata: CtPersonMasterdata): ServiceUserForm {
    const only = (list: CtMasterdataEntry[]) => (list.length === 1 ? list[0]!.id : undefined);
    return {
        statuses: [...masterdata.statuses],
        departments: [...masterdata.departments],
        campuses: [...masterdata.campuses],
        chooseDepartment: masterdata.departments.length > 1,
        chooseCampus: masterdata.campuses.length > 1,
        departmentId: only(masterdata.departments),
        campusId: only(masterdata.campuses),
    };
}

/** `ctpassstore-api` and `-2` … `-9` are all taken. */
export class ServiceUserLoginTakenError extends Error {
    constructor() {
        super(`The login names ${LOGIN} to ${LOGINS.at(-1)} are all taken`);
        this.name = 'ServiceUserLoginTakenError';
    }
}

/** The stored service user has no login name, so the backend couldn't log in as it. */
export class ServiceUserWithoutLoginError extends Error {
    constructor(personId: number) {
        super(`Person ${personId} has no login name`);
        this.name = 'ServiceUserWithoutLoginError';
    }
}

/**
 * A stored person whose login isn't one the wizard creates (`ctpassstore-api`, `-2` … `-9`): reused only after the
 * operator saw its name and login and confirmed it (security review, task E16). `access` may be written by others.
 */
export class ServiceUserNotOursError extends Error {
    constructor(personId: number) {
        super(`Person ${personId} has no login of the wizard and wasn't confirmed`);
        this.name = 'ServiceUserNotOursError';
    }
}

/** Whether a login is one the wizard creates: exactly `ctpassstore-api` or `ctpassstore-api-2` … `-9`. */
export function isOurLogin(cmsUserId: string): boolean {
    return LOGINS.includes(cmsUserId);
}

export interface StoredServiceUser {
    personId: number;
    firstName: string;
    lastName: string;
    /** `''` when the person has no login. */
    cmsUserId: string;
    /** The login is one the wizard creates: reused without asking. */
    ours: boolean;
}

/** The stored service user as ChurchTools names it, to show it before it is reused; a deleted one passes the `404` on. */
export async function describeServiceUser(ct: CtApi, personId: number): Promise<StoredServiceUser> {
    const { firstName, lastName, cmsUserId } = await ct.personLogin(personId);
    return { personId, firstName, lastName, cmsUserId, ours: isOurLogin(cmsUserId) };
}

/** Today in the instance's format for the privacy date (`Y-m-d`), in local time. */
function today(): string {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/** The privacy values a `400` names (the first of each `validOptions`), or `undefined` when it doesn't name both. */
function privacyFrom(error: CtValidationError): NewPerson['privacy'] {
    const first = (fieldId: string) => error.fields.find((f) => f.fieldId === fieldId)?.validOptions[0];
    const typeId = first('privacyPolicyAgreementTypeId');
    const whoId = first('privacyPolicyAgreementWhoId');
    return typeId === undefined || whoId === undefined ? undefined : { typeId, whoId, date: today() };
}

/**
 * The service user: `existing` (from `access.serviceUser` or the wizard session) is reused as it is, with its login
 * read back, but only when the login is ours (`isOurLogin`) or the operator `confirmed` this person
 * (`ServiceUserNotOursError` otherwise); a deleted one passes the `404` on. Otherwise creates „CtPassStore API“, no email, with the first free
 * login of `ctpassstore-api`, `-2` … `-9` (`ServiceUserLoginTakenError` after that). Privacy fields only when the
 * instance requires them: ChurchTools names their valid IDs only in the `400`, so the first create goes without, and
 * one retry sends the first of each `validOptions` with today's date (decided 2026-11-11: the service user isn't a
 * real person). Every other refusal is the caller's.
 */
export async function ensureServiceUser(
    ct: CtApi,
    choice: ServiceUserChoice,
    existing?: { personId: number; confirmed?: boolean },
): Promise<{ personId: number; cmsUserId: string; created: boolean }> {
    if (existing) {
        const { cmsUserId } = await ct.personLogin(existing.personId);
        if (cmsUserId === '') throw new ServiceUserWithoutLoginError(existing.personId);
        if (!isOurLogin(cmsUserId) && existing.confirmed !== true) throw new ServiceUserNotOursError(existing.personId);
        return { personId: existing.personId, cmsUserId, created: false };
    }
    const mandatory = await ct.privacyFieldsMandatory();
    let privacy: NewPerson['privacy'];
    for (const cmsUserId of LOGINS) {
        for (;;) {
            const person: NewPerson = {
                firstName: FIRST_NAME,
                lastName: LAST_NAME,
                cmsUserId,
                statusId: choice.statusId,
                departmentIds: [choice.departmentId],
                campusId: choice.campusId,
                ...(privacy ? { privacy } : {}),
            };
            try {
                return { personId: await ct.createPerson(person), cmsUserId, created: true };
            } catch (error) {
                if (!(error instanceof CtValidationError)) throw error;
                // A taken login and the missing privacy fields come in one answer (measured).
                const learnt = mandatory && !privacy ? privacyFrom(error) : undefined;
                if (learnt) privacy = learnt;
                if (cmsUserIdTaken(error)) break;
                if (learnt) continue;
                throw error;
            }
        }
    }
    throw new ServiceUserLoginTakenError();
}

/**
 * S1–S4 are not effective on the service user, or it holds rights the backend refuses. Names rights only. `excess`:
 * the refused ones (rules 2 and 3, e.g. from its status or a group); only the operator can remove them in ChurchTools.
 * `granted`: S1–S4 were already given to the person when the check failed (they stay; nothing revokes them).
 */
export class ServiceUserRightsNotEffectiveError extends Error {
    failed: string[];
    excess: string[];
    granted: boolean;
    constructor(failed: string[], excess: string[] = [], granted = false) {
        super(`The service user's rights don't pass the check after granting them: ${failed.join(', ')}`);
        this.name = 'ServiceUserRightsNotEffectiveError';
        this.failed = failed;
        this.excess = excess;
        this.granted = granted;
    }
}

/** The failing findings for a person's effective rights now: `failed` all of them, `excess` the refused ones (rules 2, 3). */
async function rightsFindings(ct: CtApi, personId: number, ids: RightIds): Promise<{ failed: string[]; excess: string[] }> {
    const rights = effectiveRightsOf(await ct.permissionOrigins(personId));
    const fails = serviceUserFindings({ personId, createdBySetup: true, rights }, ids).filter((f) => f.level === 'fail');
    return {
        failed: [...new Set(fails.map((f) => f.right))],
        excess: [...new Set(fails.filter((f) => f.rule !== 1 && f.rule !== 5).map((f) => f.right))],
    };
}

/**
 * First reads the person's effective rights: one holding refused rights already (`excess`, e.g. a planted
 * `access.serviceUser` pointing to an administrator) gets nothing, `ServiceUserRightsNotEffectiveError` before any
 * grant (security review, task E16). Then grants S1–S4 with one bulk call (`save`: repeatable) and reads its **effective** rights back
 * (all origins, so a status or group that gives too much shows too) and checks them with the backend's rules
 * (`serviceUserFindings`): ChurchTools answers 204 for a person it ignores and caches rights for a few seconds. The
 * read is repeated with `withRightsRetry`'s waits; still failing: `ServiceUserRightsNotEffectiveError`. Refused rights
 * (`excess`) fail at once: waiting doesn't remove them.
 */
export async function grantServiceUser(ct: CtApi, personId: number, ids: RightIds): Promise<void> {
    const before = await rightsFindings(ct, personId, ids);
    if (before.excess.length > 0) throw new ServiceUserRightsNotEffectiveError(before.excess, before.excess);
    await ct.applyPermissions(changesFor('serviceUser', { kind: 'person', personId }, ids));
    await withRightsRetry(
        async () => {
            const { failed, excess } = await rightsFindings(ct, personId, ids);
            if (failed.length > 0) throw new ServiceUserRightsNotEffectiveError(failed, excess, true);
        },
        undefined,
        (error) => error instanceof ServiceUserRightsNotEffectiveError && error.excess.length === 0,
    );
}

/**
 * Sets the generated password (W8): `'set'` only when ChurchTools answered JSON `status: 'success'`; every other
 * outcome (HTTP error, an answer that isn't JSON, another status, a network error, AJAX switched off) is `'manual'`:
 * the page then shows the password once and the operator sets it in ChurchTools. Never throws, never logs.
 */
export async function setServicePassword(ct: CtApi, personId: number, password: string): Promise<'set' | 'manual'> {
    try {
        await ct.setPersonPassword(personId, password);
        return 'set';
    } catch {
        return 'manual';
    }
}
