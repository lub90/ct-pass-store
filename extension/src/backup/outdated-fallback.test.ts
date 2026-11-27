/**
 * „Sicherung“ once the migration's folder is deleted (`OUTDATED_BACKUP` is `undefined`): an old file is refused with
 * its own text, before anything is compared or written, and the backup of an old installation is not offered.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../i18n/en';
import { button, cleanup, click, permissions, SETUP_COMPLETED_ID, start } from '../views/settings/settings-harness';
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

describe('„Sicherung“ of an old installation without the support', () => {
    const OLD_SETTINGS = { requirePasswordForPasswordChange: true, allowCustomPassword: false, adminUsers: [1], readAccessUsers: [], passwordLength: 8, backendUrl: 'https://pw.example' };
    const OLD_INSTALLATION = {
        path: '/settings/backup',
        operator: true,
        settings: OLD_SETTINGS,
        access: null,
        categories: ['settings', 'encryptionSettings', 'passwordStore', 'setupCompleted'] as ('settings' | 'encryptionSettings' | 'passwordStore' | 'setupCompleted')[],
        values: [{ categoryId: SETUP_COMPLETED_ID, value: { setupCompleted: true } }],
        permissions: { ...permissions({ operator: true }), 'view custom category': [11, 13, 14, SETUP_COMPLETED_ID] },
    };

    it('„Sicherung herunterladen“ names the outdated installation and offers no file', async () => {
        const blobs: Blob[] = [];
        Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: (b: Blob) => (blobs.push(b), 'blob:x/1') });
        const { wrapper } = await start(OLD_INSTALLATION);
        await click(wrapper, 'Sicherung herunterladen');
        expect(wrapper.find('main .ceu-banner--error').text()).toBe(
            'Diese Installation stammt von einer älteren CtPassStore-Version. Installiere zuerst die letzte Version mit Datenumstellung (0.x) und stelle die Daten damit um.',
        );
        expect(blobs).toEqual([]);
    });
});
