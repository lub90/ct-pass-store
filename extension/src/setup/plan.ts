/**
 * The setup planner (wizard spec 5 and 6): which step comes next, from what ChurchTools has now and what the
 * in-memory wizard session holds. Pure functions; resuming after a reload is the normal path, so ChurchTools wins
 * over the session wherever it can answer.
 */
import type { AccessV2 } from '../model/schemas';
import type { CategoryName } from './rights';
import type { OperatorStatus } from './provision/operator';
import type { SetupSession } from './session';

export type StepId = 'requirements' | 'backend' | 'categories' | 'key' | 'groups' | 'serviceUser' | 'oauth' | 'connect' | 'binding' | 'done';
export type SetupMode = 'setup' | 'reconnect';

export interface SetupFacts {
    operator: OperatorStatus;
    /** Which of the four categories exist. */
    categories: Record<CategoryName, boolean>;
    publicKey: boolean;
    /** The stored `access` value; `null` while it isn't written. */
    access: AccessV2 | null;
    /** Of the group IDs in `access`, those ChurchTools still has. Lets a later page tell that the stored admins group exists. */
    existingGroupIds: number[];
    /**
     * The stored groups' rights read back as granted (U1, U2, A1, A2, A5; wizard spec 5 step 5). `access` is written as soon as
     * both groups exist, before their rights, so a group whose grant didn't arrive is granted again, never created again.
     */
    groupRightsOk: boolean;
    /** Of the stored service user's person ID, the ones ChurchTools still has (empty or the one ID). */
    existingPersonIds: number[];
    /** The stored `settings` value (only what the planner reads); `null` while it isn't written. */
    settings: { oauthClientId?: string; backendUrl?: string } | null;
}

const groupsReady = (facts: SetupFacts): boolean =>
    facts.access !== null &&
    [facts.access.groups.users.groupId, facts.access.groups.admins.groupId].every((id) => facts.existingGroupIds.includes(id)) &&
    facts.groupRightsOk;

const serviceUserReady = (facts: SetupFacts, session: SetupSession): boolean => {
    const stored = facts.access?.serviceUser;
    // The password exists only in memory: without it the step is repeated (new password for the same person).
    return session.password !== undefined && stored !== undefined && facts.existingPersonIds.includes(stored.personId);
};

export function nextStep(facts: SetupFacts, session: SetupSession, mode: SetupMode = 'setup'): StepId {
    if (!facts.operator.operator) return 'requirements';
    if (session.backendUrl === undefined) return 'backend';
    if (mode === 'setup') {
        if (Object.values(facts.categories).some((exists) => !exists)) return 'categories';
        if (!facts.publicKey) return 'key';
        if (!groupsReady(facts)) return 'groups';
    }
    if (!serviceUserReady(facts, session)) return 'serviceUser';
    if (session.oauth === undefined) return 'oauth';
    if (session.done === undefined) return 'connect';
    return session.binding === 'ok' ? 'done' : 'binding';
}

/**
 * The old OAuth client to delete (by `identifier`) when a new one is created: setup resumed with the secret lost
 * (spec 5 rule 2, deleted before the new one is created), reconnect (spec 6, only after the binding check). With a
 * `backendUrl` in settings the installation works, so the old client is deleted only after the binding check in any mode.
 */
export function staleOAuthClient(
    facts: SetupFacts,
    session: SetupSession,
    mode: SetupMode,
): { identifier: string; deleteWhen: 'beforeCreate' | 'afterBinding' } | null {
    const identifier = session.staleOAuthIdentifier ?? facts.settings?.oauthClientId;
    if (identifier === undefined || identifier === session.oauth?.identifier) return null;
    return { identifier, deleteWhen: mode === 'reconnect' || facts.settings?.backendUrl !== undefined ? 'afterBinding' : 'beforeCreate' };
}
