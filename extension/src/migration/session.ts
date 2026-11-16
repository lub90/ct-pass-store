/**
 * The migration session (wizard spec 7): part A's wizard session plus what only the migration knows in memory. Like
 * part A's it holds the OAuth secret and the service-user password, so it is never serialised: no `toJSON`, no
 * storage, no logging. A reload drops it; the planner then resumes from what ChurchTools has (spec 7 rule 2).
 */
import { newSession, type SetupSession } from '../setup/session';

export interface MigrationSession extends SetupSession {
    /** Step 2: the backup of the old layout was downloaded. */
    backupDownloaded?: true;
    /** Step 2: the operator ticked „Ich habe die Sicherung heruntergeladen und sicher abgelegt.“ Done only with both. */
    backupConfirmed?: true;
    /** Step 6: the machine-clients page was passed (valid clients written, invalid ones listed and dropped). */
    clientsMoved?: true;
    /** Step 7: the rights cleanup was confirmed or skipped. */
    rights?: 'cleaned' | 'skipped';
    /** Step 11: the old API user was deleted or the step skipped. */
    oldUserHandled?: 'deleted' | 'skipped';
}

export const newMigrationSession = (): MigrationSession => newSession();
