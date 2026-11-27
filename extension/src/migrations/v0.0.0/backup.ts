import type { OutdatedBackup } from '@/backup/outdated';
import { EncryptionSettingsSchema, PasswordEntrySchema } from '@/model/schemas';
import { OldSettingsSchema, SetupCompletedSchema } from './schemas';

/** What the old installation (v0.0.0) adds to „Sicherung“: its files (`layout: 'old'`) hold these categories. */
export const V000_BACKUP: OutdatedBackup = {
    schemas: { settings: OldSettingsSchema, encryptionSettings: EncryptionSettingsSchema, passwordStore: PasswordEntrySchema, setupCompleted: SetupCompletedSchema },
};
