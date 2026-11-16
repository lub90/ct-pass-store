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
    /** `settings` has `schema` (written as layout 2 at the start of step 9). */
    settingsIsV2: boolean;
    /** The `setupCompleted` category exists (old marker, or created in step 4; deleted in step 10). */
    setupCompletedExists: boolean;
    /** Every valid old machine client is in `access.machineClients`, or `settings` is layout 2 already. */
    machineClientsMoved: boolean;
    /** `encryptionSettings` holds no value (a missing category counts as empty); `null` when it can't be read yet. */
    encryptionSettingsEmpty: boolean | null;
    /** `passwordStore` holds a value (a missing category has none); `null` when it can't be read yet. */
    passwordStoreHasEntries: boolean | null;
}

/** Spec 7 step 4: without the key the stored passwords are lost; the operator restores a backup instead. */
const keyLost = (facts: MigrationFacts): boolean => facts.encryptionSettingsEmpty === true && facts.passwordStoreHasEntries === true;

export function nextMigrationStep(facts: MigrationFacts, session: MigrationSession): MigrationStep {
    if (!facts.operator.operator) return 'requirements';
    // Step 2 precedes every write, so a layout-2 `settings` proves the backup was taken in an earlier session.
    const backupDone = session.backupDownloaded === true && session.backupConfirmed === true;
    if (!backupDone && !facts.settingsIsV2) return 'backup';
    if (keyLost(facts)) return 'keyLost';
    // `backendUrl` is written only after the binding check (step 10, E6): what remains is deleting the marker, then step 11.
    if (facts.settings?.backendUrl !== undefined) return facts.setupCompletedExists || session.oldUserHandled !== undefined ? 'done' : 'oldUser';

    const setup = nextStep(facts, session, 'setup');
    if (setup === 'requirements' || setup === 'backend') return setup;
    if (setup === 'categories' || !facts.setupCompletedExists) return 'categories';
    // A new key only when passwordStore is known to be empty; unknown means the read rights (O1) aren't effective yet.
    if (setup === 'key') return facts.passwordStoreHasEntries === false ? 'key' : 'categories';
    if (setup === 'groups') return 'groups';
    if (!facts.machineClientsMoved && session.clientsMoved !== true) return 'clients';
    // The cleanup (step 7) precedes step 9, so a layout-2 `settings` proves it was passed.
    if (session.rights === undefined && !facts.settingsIsV2) return 'rights';
    return setup;
}
