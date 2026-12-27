import { OperatorRightsNotEffectiveError } from '@/setup/provision/categories';
import { failureText } from '@/wizard/failure';
import { BackupUnreadableError, BackupValueError, OutdatedInstallationError } from './collect';

type Translate = (key: string, params?: Record<string, unknown>) => string;

/**
 * The text for a failed `collectBackup`, the same on „Sicherung“ and in the migration's support: an outdated installation
 * without the migration's support, a value that isn't JSON, a file the restore would refuse (the support's own text,
 * e.g. half-migrated; differing duplicates; a category that doesn't fit), rights that aren't effective yet, or
 * anything else. Names categories, never a value.
 */
export function backupFailureText(t: Translate, error: unknown): string {
    if (error instanceof OutdatedInstallationError) return t('state.outdatedInstallation');
    if (error instanceof BackupValueError) return t('backup.invalidValue', { category: error.category });
    if (error instanceof BackupUnreadableError) {
        if (error.outdatedText !== null) return t(error.outdatedText);
        if (error.category === undefined) return t('backup.unreadableFile');
        return t(error.duplicates ? 'backup.unreadableDuplicates' : 'backup.unreadable', { category: error.category });
    }
    if (error instanceof OperatorRightsNotEffectiveError) return t('backup.rightsNotEffective');
    return failureText(t, error, 'backup.failed');
}
