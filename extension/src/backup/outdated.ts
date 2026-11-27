import type * as v from 'valibot';
import { V000_BACKUP } from '@/migrations/v0.0.0/backup'; // migration v0.0.0 hook
import type { ExtraCategory } from '@/setup/provision/categories';
import type { BackupCategory } from './format';

/** What a migration adds to „Sicherung“ for the outdated installation it serves (files with `layout: 'old'`). */
export interface OutdatedBackup {
    /** Schemas of the categories an old file holds (`readBackup`). */
    readonly schemas: Readonly<Partial<Record<BackupCategory, v.GenericSchema>>>;
    /** The old installation's marker category (`setupCompleted`), read into its files. */
    readonly marker: ExtraCategory & { readonly name: 'setupCompleted' };
    /** Categories an old file never holds (`access`): left out when collected. */
    readonly absent: readonly BackupCategory[];
    /** Whether a collected old file couldn't be restored because its newest `settings` are converted already. */
    halfMigrated(newestSettings: unknown): boolean;
    /** i18n keys of the backup page's texts for old files. */
    readonly texts: { readonly halfMigrated: string };
}

const SUPPORT: readonly OutdatedBackup[] = [
    V000_BACKUP, // migration v0.0.0 hook
];

/** The support of the migration there is; `undefined` once its folder is deleted. */
export const OUTDATED_BACKUP: OutdatedBackup | undefined = SUPPORT[0];
