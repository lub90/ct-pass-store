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
    /** i18n keys of the backup page's texts for old files and for a marker a restore keeps. */
    readonly texts: { readonly halfMigrated: string; readonly markerKept: string };
}

const SUPPORT: readonly OutdatedBackup[] = [
    V000_BACKUP, // migration v0.0.0 hook
];

/** The support of the migration there is; `undefined` once its folder is deleted. */
export const OUTDATED_BACKUP: OutdatedBackup | undefined = SUPPORT[0];
