import type { MigrationMessages } from '@/i18n';
import de from './de';
import en from './en';

/** The migration's texts (namespace `migration`), merged into the app's messages at the i18n entry. */
export default { de, en } satisfies MigrationMessages;
