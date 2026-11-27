import type * as v from 'valibot';
import { V000_BACKUP } from '@/migrations/v0.0.0/backup'; // migration v0.0.0 hook
import type { BackupCategory } from './format';

/** What a migration adds to „Sicherung“ for the outdated installation it serves (files with `layout: 'old'`). */
export interface OutdatedBackup {
    /** Schemas of the categories an old file holds (`readBackup`). */
    readonly schemas: Readonly<Partial<Record<BackupCategory, v.GenericSchema>>>;
}

const SUPPORT: readonly OutdatedBackup[] = [
    V000_BACKUP, // migration v0.0.0 hook
];

/** The support of the migration there is; `undefined` once its folder is deleted. */
export const OUTDATED_BACKUP: OutdatedBackup | undefined = SUPPORT[0];
