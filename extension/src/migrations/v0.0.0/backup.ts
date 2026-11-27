import type { OutdatedBackup } from '@/backup/outdated';
import { isCurrentLayoutSettings } from '@/model/layout';
import { EncryptionSettingsSchema, PasswordEntrySchema } from '@/model/schemas';
import { markBackupRestored } from './handoff';
import { deleteSetupCompleted, grantSetupCompleted, SETUP_COMPLETED } from './marker';
import { OldSettingsSchema, SetupCompletedSchema } from './schemas';

/**
 * What the old installation (v0.0.0) adds to „Sicherung“: its files (`layout: 'old'`) hold these categories, with the
 * marker `setupCompleted` and without `access`; one whose newest `settings` are layout 2 already (a migration stopped
 * after step 9) couldn't be restored. A restore writes an old file with the marker before `settings`; a layout-2 file
 * deletes the marker category after `settings` (as migration step 10).
 */
export const V000_BACKUP: OutdatedBackup = {
    schemas: { settings: OldSettingsSchema, encryptionSettings: EncryptionSettingsSchema, passwordStore: PasswordEntrySchema, setupCompleted: SetupCompletedSchema },
    marker: SETUP_COMPLETED,
    absent: ['access'],
    halfMigrated: isCurrentLayoutSettings,
    order: ['encryptionSettings', 'passwordStore', 'setupCompleted', 'settings'],
    grantMarker: grantSetupCompleted,
    deleteMarker: deleteSetupCompleted,
    startAfterRestore: markBackupRestored,
    texts: { halfMigrated: 'migration.backupHalfMigrated', markerKept: 'migration.restore.markerKept', restored: 'migration.restore.restored', startMigration: 'migration.restore.start' },
};
