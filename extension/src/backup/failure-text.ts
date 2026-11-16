import { OperatorRightsNotEffectiveError } from '@/setup/provision/categories';
import { BackupUnreadableError, BackupValueError } from './collect';

type Translate = (key: string, params?: Record<string, unknown>) => string;

/**
 * The text for a failed `collectBackup`, the same on „Sicherung“ and in migration step 2 (I3): a value that isn't JSON,
 * a file the restore would refuse (half-migrated, differing duplicates, a category that doesn't fit), rights that
 * aren't effective yet, or anything else. Names categories, never a value.
 */
export function backupFailureText(t: Translate, error: unknown): string {
    if (error instanceof BackupValueError) return t('backup.invalidValue', { category: error.category });
    if (error instanceof BackupUnreadableError) {
        if (error.halfMigrated) return t('backup.halfMigrated');
        if (error.category === undefined) return t('backup.unreadableFile');
        return t(error.duplicates ? 'backup.unreadableDuplicates' : 'backup.unreadable', { category: error.category });
    }
    if (error instanceof OperatorRightsNotEffectiveError) return t('backup.rightsNotEffective');
    return t('backup.failed');
}
