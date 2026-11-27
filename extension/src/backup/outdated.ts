import type { CtApi } from 'ct-utils';
import type * as v from 'valibot';
import { V000_BACKUP } from '@/migrations/v0.0.0/backup'; // migration v0.0.0 hook
import type { SetupContext } from '@/setup/facts';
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
    /** Write order of an old file's restore. */
    readonly order: readonly BackupCategory[];
    /** Adds the operator's data rights on the marker for a restore (add only, read back). */
    grantMarker(ct: CtApi, operatorId: number, categoryId: number): Promise<void>;
    /** Deletes the marker category with its values; the caller has stored `backendUrl` before. */
    deleteMarker(ct: CtApi, context: SetupContext, operatorId: number): Promise<void>;
    /** Opens the migration with its backup step done: the restored old file is the backup (kept in memory only). */
    startAfterRestore(): void;
    /** i18n keys of the backup page's texts for old files, for a marker a restore keeps, and for the hand-off after a restore. */
    readonly texts: { readonly halfMigrated: string; readonly markerKept: string; readonly restored: string; readonly startMigration: string };
}

const SUPPORT: readonly OutdatedBackup[] = [
    V000_BACKUP, // migration v0.0.0 hook
];

/** The one entry of `support`, if any; more than one fails at module load rather than leaving the others unused. */
export function singleSupport(support: readonly OutdatedBackup[]): OutdatedBackup | undefined {
    if (support.length > 1) throw new Error(`backup/outdated.ts: SUPPORT holds more than one migration's support (${support.length})`);
    return support[0];
}

/** The migration's support, if any. */
export const OUTDATED_BACKUP: OutdatedBackup | undefined = singleSupport(SUPPORT);
