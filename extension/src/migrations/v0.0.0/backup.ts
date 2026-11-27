import type { OutdatedBackup } from '@/backup/outdated';
import { isCurrentLayoutSettings } from '@/model/layout';
import { EncryptionSettingsSchema, PasswordEntrySchema } from '@/model/schemas';
import { OldSettingsSchema, SetupCompletedSchema } from './schemas';

/**
 * What the old installation (v0.0.0) adds to „Sicherung“: its files (`layout: 'old'`) hold these categories, with the
 * marker `setupCompleted` and without `access`; one whose newest `settings` are layout 2 already (a migration stopped
 * after step 9) couldn't be restored.
 */
export const V000_BACKUP: OutdatedBackup = {
    schemas: { settings: OldSettingsSchema, encryptionSettings: EncryptionSettingsSchema, passwordStore: PasswordEntrySchema, setupCompleted: SetupCompletedSchema },
    marker: { name: 'setupCompleted', shorty: 'setC' },
    absent: ['access'],
    halfMigrated: isCurrentLayoutSettings,
    texts: { halfMigrated: 'backup.halfMigrated' },
};
