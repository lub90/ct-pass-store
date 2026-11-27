/**
 * Migration step 11 (wizard spec 7): who may not be picked as the old API user to delete. Pure; the page lists the
 * reason, and the delete itself is checked again by the caller right before it (the operator re-check).
 */
export type OldUserRefusal = 'operator' | 'serviceUser' | 'member';

export interface OldUserFacts {
    operatorId: number;
    /** The new service user, once there is one (it is always new in a migration, W10). */
    serviceUserId: number | null;
    /** The members of the users and the admins group. */
    groupMembers: ReadonlySet<number>;
}

/** Why `personId` may not be deleted as the old API user, in this priority; null if nothing speaks against it. */
export function oldUserRefusal(personId: number, facts: OldUserFacts): OldUserRefusal | null {
    if (personId === facts.operatorId) return 'operator';
    if (facts.serviceUserId !== null && personId === facts.serviceUserId) return 'serviceUser';
    if (facts.groupMembers.has(personId)) return 'member';
    return null;
}
