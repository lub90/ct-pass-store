/**
 * „Sicherung“ once the migration's folder is deleted (`OUTDATED_BACKUP` is `undefined`): an old file is refused with
 * its own text, before anything is compared or written.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../i18n/en';
import { button, cleanup, start } from '../views/settings/settings-harness';
import { backupOf, FULL, pickFile } from './backup-harness';

vi.mock('@/backup/outdated', () => ({ OUTDATED_BACKUP: undefined }));

afterEach(cleanup);

const OLD_FILE = backupOf(
    {
        settings: [{ requirePasswordForPasswordChange: true, allowCustomPassword: false, adminUsers: [1], readAccessUsers: [], passwordLength: 8, backendUrl: 'https://pw.example' }],
        passwordStore: [{ personId: 5, secondaryPwd: 'QUJDRA==' }],
        setupCompleted: [{ setupCompleted: true }],
    },
    { layout: 'old' },
);

describe('„Sicherung“ without the support of an outdated installation', () => {
    it('refuses an old file: „Dateiformat wird nicht mehr unterstützt“, no comparison, nothing written', async () => {
        const { wrapper, writes } = await start(FULL);
        await pickFile(wrapper, OLD_FILE);
        expect(wrapper.find('main .ceu-banner--error').text()).toBe('Dateiformat wird nicht mehr unterstützt');
        expect(wrapper.find('main .cps-restore__compare').exists()).toBe(false);
        expect(button(wrapper, 'Sicherung zurückspielen')).toBeUndefined();
        expect(writes).toEqual([]);
    });
    it('the English text', async () => {
        expect(en.backup.restore.unsupportedFormat).toBe('File format is no longer supported');
        const { wrapper } = await start({ ...FULL, language: 'en' });
        await pickFile(wrapper, OLD_FILE);
        expect(wrapper.find('main .ceu-banner--error').text()).toBe('File format is no longer supported');
    });
});
