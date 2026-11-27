/**
 * The migration planner (wizard spec 7): which step comes next, from what ChurchTools has now and what the in-memory
 * migration session holds. Pure; resuming after a reload is the normal path (spec 7 rule 2, setup rule 1), so
 * ChurchTools wins over the session wherever it can answer. The steps shared with the setup are decided by part A's
 * planner, so both wizards resume them the same way.
 */
import { nextStep, type SetupFacts } from '../setup/plan';
import type { MigrationSession } from './session';

export type MigrationStep =
    | 'requirements'
    | 'backup'
    /** Terminal stop: `encryptionSettings` has no key while `passwordStore` has entries (spec 7 step 4). */
    | 'keyLost'
    /**
     * Terminal stop (security review F3): `settings` is layout 2 while `setupCompleted` exists, but without what this
     * wizard writes before step 9 converts it. Someone changed the settings outside the migration; never continued.
     */
    | 'settingsTampered'
    /**
     * A retry, not a stop (security review N2): `settings` is layout 2 while `setupCompleted` exists, but `access` can't
     * be read yet (the operator's rights on it aren't effective). Never `settingsTampered` on what can't be read.
     */
    | 'unreadable'
    | 'backend'
    | 'categories'
    | 'key'
    | 'groups'
    | 'clients'
    | 'rights'
    | 'serviceUser'
    | 'oauth'
    | 'connect'
    | 'binding'
    | 'done'
    | 'oldUser';

export interface MigrationFacts extends SetupFacts {
    /** The stored `settings` value while it is still layout 1 (its text if it isn't JSON); `null` when missing, unreadable or already layout 2. */
    oldSettings: unknown;
    /** The newest `settings` value is layout 2 (`isCurrentLayoutSettings`; written so at the start of step 9). */
    settingsIsV2: boolean;
    /** The `setupCompleted` category exists (old marker, or created in step 4; deleted in step 10). */
    setupCompletedExists: boolean;
    /** Every valid old machine client is in `access.machineClients`, or `settings` is layout 2 already. */
    machineClientsMoved: boolean;
    /** `encryptionSettings` holds no value (a missing category counts as empty); `null` when it can't be read yet. */
    encryptionSettingsEmpty: boolean | null;
    /** `passwordStore` holds a value (a missing category has none); `null` when it can't be read yet. */
    passwordStoreHasEntries: boolean | null;
    /** `settings` holds several values, the newest not layout 2, and they differ in content (I2): the migration stops. */
    oldSettingsDiffer: boolean;
    /** The `access` category exists, but the operator's rights on it (O1) aren't effective yet (N2): unknown, not missing. */
    accessUnreadable: boolean;
}

/** Spec 7 step 4: without the key the stored passwords are lost; the operator restores a backup instead. */
const keyLost = (facts: MigrationFacts): boolean => facts.encryptionSettingsEmpty === true && facts.passwordStoreHasEntries === true;

/**
 * Security review F3: a layout-2 `settings` value while `setupCompleted` still exists is the migration's own (step 9
 * ran) only with what steps 5, 8 and 9 wrote before it: `access` with both groups and the service user, and the new
 * `oauthClientId` (step 9 writes it with the conversion). Without them someone wrote the value outside the migration
 * (e.g. a planted `backendUrl`); it must never let the planner skip the backup, the rights or jump to step 10.
 */
export function settingsTampered(facts: MigrationFacts): boolean {
    if (!facts.settingsIsV2 || !facts.setupCompletedExists) return false;
    const { access } = facts;
    const prepared = access !== null && access.groups?.users !== undefined && access.groups?.admins !== undefined && access.serviceUser !== undefined;
    return !prepared || !facts.settings?.oauthClientId;
}

export function nextMigrationStep(facts: MigrationFacts, session: MigrationSession): MigrationStep {
    if (!facts.operator.operator) return 'requirements';
    if (facts.settingsIsV2 && facts.setupCompletedExists && facts.accessUnreadable) return 'unreadable';
    if (settingsTampered(facts)) return 'settingsTampered';
    // Step 2 precedes every write, so a layout-2 `settings` this wizard wrote (not tampered, above) proves the backup was
    // taken in an earlier session.
    const backupDone = session.backupDownloaded === true && session.backupConfirmed === true;
    if (!backupDone && !facts.settingsIsV2) return 'backup';
    if (keyLost(facts)) return 'keyLost';
    // `backendUrl` is written only after the binding check (step 10, E6): what remains is deleting the marker, then step 11.
    // The rights (step 7) are shown again first: only the session marks them done (F3). Without this session's binding
    // check the done page asks to confirm the stored address before it deletes the marker.
    if (facts.settings?.backendUrl !== undefined) {
        if (facts.setupCompletedExists && session.rights === undefined) return 'rights';
        return facts.setupCompletedExists || session.oldUserHandled !== undefined ? 'done' : 'oldUser';
    }

    const setup = nextStep(facts, session, 'setup');
    if (setup === 'requirements' || setup === 'backend') return setup;
    if (setup === 'categories' || !facts.setupCompletedExists) return 'categories';
    // A new key only when passwordStore is known to be empty; unknown means the read rights (O1) aren't effective yet.
    if (setup === 'key') return facts.passwordStoreHasEntries === false ? 'key' : 'categories';
    if (setup === 'groups') return 'groups';
    if (!facts.machineClientsMoved && session.clientsMoved !== true) return 'clients';
    // F3: only the session marks the cleanup done, never a layout-2 `settings`; a resume lists the rights again
    // (reading only; confirming with nothing ticked continues).
    if (session.rights === undefined) return 'rights';
    return setup;
}
