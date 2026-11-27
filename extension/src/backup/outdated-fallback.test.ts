/**
 * „Sicherung“ once the migration's folder is deleted (`OUTDATED_BACKUP` is `undefined`): an old file is refused with
 * its own text, before anything is compared or written, and the backup of an old installation is not offered.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../i18n/en';
import { ACCESS, button, cleanup, click, permissions, settle, SETTINGS, SETUP_COMPLETED_ID, start } from '../views/settings/settings-harness';
import { backupOf, FULL, pickFile } from './backup-harness';

vi.mock('@/backup/outdated', () => ({ OUTDATED_BACKUP: undefined }));
// The throttle (9 per second) is tested in throttle.test.ts and restore.test.ts; here it would only slow the page down.
vi.mock('./throttle', () => ({ throttle: () => <T>(call: () => Promise<T>) => call() }));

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
    it('a v2 file onto an instance that still has setupCompleted leaves the marker alone: the state stays outdated-installation', async () => {
        const h = await start({
            ...FULL,
            categories: [...FULL.categories, 'setupCompleted'] as typeof FULL.categories,
            values: [{ categoryId: SETUP_COMPLETED_ID, value: { setupCompleted: true } }],
            // `view custom data` on the marker only so the test can read it afterwards; the restore needs none there.
            permissions: { ...FULL.permissions, 'view custom category': [...FULL.permissions['view custom category'], SETUP_COMPLETED_ID], 'view custom data': [...FULL.permissions['view custom data'], SETUP_COMPLETED_ID] },
        });
        const deletes = { values: [] as number[], categories: [] as number[] };
        const deleteValue = h.ct.deleteValue.bind(h.ct);
        const deleteCategory = h.ct.deleteCategory.bind(h.ct);
        h.ct.deleteValue = (m, c, id) => (deletes.values.push(c), deleteValue(m, c, id));
        h.ct.deleteCategory = (m, c) => (deletes.categories.push(c), deleteCategory(m, c));
        await pickFile(h.wrapper, backupOf({ settings: [SETTINGS], access: [ACCESS] }));
        expect(h.wrapper.find('main .cps-restore__marker-kept').exists()).toBe(false);
        expect(h.wrapper.find('main .cps-restore__compare').text()).not.toContain('setupCompleted');
        await h.wrapper.find<HTMLInputElement>('main .cps-restore__host input').setValue('ct.example');
        await settle();
        await click(h.wrapper, 'Sicherung zurückspielen');
        await settle();
        expect(h.writes.map((w) => w.categoryId)).toContain(11);
        expect(h.writes.filter((w) => w.categoryId === SETUP_COMPLETED_ID)).toEqual([]);
        expect(deletes.values).not.toContain(SETUP_COMPLETED_ID);
        expect(deletes.categories).toEqual([]);
        expect((await h.fakeCt.categories(7)).map((c) => c.name)).toContain('setupCompleted');
        expect((await h.fakeCt.values(7, SETUP_COMPLETED_ID)).map((x) => JSON.parse(x.value) as unknown)).toEqual([{ setupCompleted: true }]);
        expect((await h.store.readStartup()).outdatedLayout).toBe(true);
        // A page load: the app state is outdated-installation again. What it shows the operator depends on the
        // migration's folder (its migration wizard, or the core notice that `app.test.ts` pins without the folder);
        // either way no page of the set-up extension: the card without navigation, no „Mein Zweitpasswort“.
        const wrapper = await h.remount('/');
        expect(wrapper.find('.ceu-frame--card').exists()).toBe(true);
        expect(wrapper.find('nav').exists()).toBe(false);
        expect(wrapper.find('main h1').exists() && wrapper.find('main h1').text() === 'Mein Zweitpasswort').toBe(false);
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
