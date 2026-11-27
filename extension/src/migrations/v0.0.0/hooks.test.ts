/**
 * App layer (mounted): what the support of the old installation (v0.0.0) adds to „Sicherung“ – the restore of an old file
 * ends in `outdated-installation`, hands over to the migration, the page names the marker a restore keeps, and the backup
 * of a half-migrated instance gets its own text – and to the setup, whose backend step carries the old-installation hint.
 */
import type { VueWrapper } from '@vue/test-utils';
import forge from 'node-forge';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { backupOf, FULL, pickFile } from '@/backup/backup-harness';
import { ENCRYPTION_ID, SETTINGS, SETTINGS_ID, SETUP_COMPLETED_ID, STORE_ID, button, cleanup, click, permissions, settle, start } from '@/views/settings/settings-harness';

// The throttle (9 per second) is tested in throttle.test.ts and restore.test.ts; here it would only slow the page down.
vi.mock('@/backup/throttle', () => ({ throttle: () => <T>(call: () => Promise<T>) => call() }));

afterEach(cleanup);

const RESTORE = {
    start: 'Sicherung zurückspielen',
    migration: 'Die Erweiterung ist jetzt im Zustand „Datenumstellung nötig“. Als Nächstes kommt die Datenumstellung.',
    startMigration: 'Datenumstellung jetzt starten',
};
const SERVICE_USER = 2900;
const USERS_ROLE = 400;
const ADMINS_ROLE = 410;
const PERSONS = [{ id: SERVICE_USER, firstName: 'CtPassStore', lastName: 'API', cmsUserId: 'ctpassstore-api' }];
const GROUPS = {
    groups: [
        { id: 40, name: 'CtPassStore Nutzer', memberIds: [] },
        { id: 41, name: 'CtPassStore Admins', memberIds: [1] },
    ],
    groupRoles: [
        { id: USERS_ROLE, groupId: 40 },
        { id: ADMINS_ROLE, groupId: 41 },
    ],
};
const RESTORE_START = { ...FULL, ...GROUPS, persons: PERSONS };
const ENTRY = { personId: 5, secondaryPwd: 'QUJDRA==' };

let pem: string;
beforeAll(() => {
    pem = forge.pki.publicKeyToPem(forge.pki.rsa.generateKeyPair({ bits: 4096, e: 0x10001 }).publicKey);
}, 120_000);

/** Picks the file, types the host and checks the key box when shown, then starts the restore. */
async function restore(wrapper: VueWrapper, file: unknown): Promise<void> {
    await pickFile(wrapper, file);
    if (wrapper.find('main .cps-restore__host input').exists()) {
        await wrapper.find<HTMLInputElement>('main .cps-restore__host input').setValue('ct.example');
        await settle();
    }
    const key = wrapper.find<HTMLInputElement>('main .cps-restore__key input[type="checkbox"]');
    if (key.exists()) await key.setValue(true);
    await settle();
    await click(wrapper, RESTORE.start);
    await settle();
}

describe('„Sicherung“ with the support of the old installation', () => {
    it('an old-layout backup ends with outdated-installation and grants no group rights', async () => {
        const h = await start(RESTORE_START);
        const old = backupOf(
            {
                settings: [{ requirePasswordForPasswordChange: true, allowCustomPassword: false, adminUsers: [1], readAccessUsers: [], passwordLength: 8, backendUrl: 'https://pw.example' }],
                encryptionSettings: [{ publicKey: pem }],
                passwordStore: [ENTRY],
                setupCompleted: [{ setupCompleted: true }],
            },
            { layout: 'old' },
        );
        await restore(h.wrapper, old);
        expect(h.wrapper.find('main').text()).toContain(RESTORE.migration);
        expect(await h.fakeCt.domainPermissions('group_role', USERS_ROLE)).toEqual([]);
        expect(h.wrapper.find('main .cps-restore-rights').exists()).toBe(false);
        expect(h.selfTests).toEqual([]);
        // The app started in another state: only a page load brings the migration (which then asks for its own backup).
        expect(button(h.wrapper, RESTORE.startMigration)).toBeUndefined();
        expect(button(h.wrapper, 'Seite neu laden')).toBeDefined();
    });

    it('an old-layout restore on an old installation offers „Datenumstellung jetzt starten“: the migration opens with the backup done', async () => {
        const oldSettings = { requirePasswordForPasswordChange: true, allowCustomPassword: false, adminUsers: [1], readAccessUsers: [], passwordLength: 8, backendUrl: 'https://pw.example' };
        const h = await start({
            path: '/settings/backup',
            operator: true,
            settings: oldSettings,
            access: null,
            categories: ['settings', 'encryptionSettings', 'passwordStore', 'setupCompleted'],
            publicKey: pem,
            values: [{ categoryId: SETUP_COMPLETED_ID, value: { setupCompleted: true } }],
            permissions: { ...permissions({ operator: true }), 'view custom category': [SETTINGS_ID, ENCRYPTION_ID, STORE_ID, SETUP_COMPLETED_ID], 'view custom data': [SETTINGS_ID], 'create custom data': [], 'edit custom data': [], 'delete custom data': [] },
        });
        const old = backupOf({ settings: [oldSettings], encryptionSettings: [{ publicKey: pem }], passwordStore: [ENTRY], setupCompleted: [{ setupCompleted: true }] }, { layout: 'old' });
        await restore(h.wrapper, old);
        expect(h.wrapper.find('main').text()).toContain(RESTORE.migration);
        await click(h.wrapper, RESTORE.startMigration);
        expect(h.router.currentRoute.value.path).toBe('/');
        expect(h.wrapper.find('main .cps-migration .cps-setup__step').text()).toBe('Schritt 3 von 11: Backend');
    });
});

describe('„Sicherung“ with the support: the marker a restore keeps', () => {
    const START = { ...RESTORE_START, viewGroupIds: [40] };
    it('a v2 file without a backend address says the old setup marker stays (I1)', async () => {
        const { wrapper } = await start({ ...START, categories: [...FULL.categories, 'setupCompleted'] as typeof FULL.categories, values: [{ categoryId: SETUP_COMPLETED_ID, value: { setupCompleted: true } }] });
        await pickFile(wrapper, backupOf({ settings: [{ ...SETTINGS, backendUrl: undefined }] }));
        expect(wrapper.find('main .cps-restore__marker-kept').text()).toBe('Die Datei enthält keine Backend-Adresse, deshalb bleibt die Einrichtungsmarke der alten Version (setupCompleted) bestehen: Danach ist die Erweiterung weiter im Zustand „Datenumstellung nötig“.');
        await pickFile(wrapper, backupOf({ settings: [SETTINGS] }));
        expect(wrapper.find('main .cps-restore__marker-kept').exists()).toBe(false);
    });
});

describe('„Sicherung“ with the support: the backup of a half-migrated instance', () => {
    const HALF_MIGRATED = 'Die Sicherung wird nicht angeboten: Die Datenumstellung ist nur zum Teil gelaufen (die Einstellungen sind schon im neuen Format, die Marke der alten Version gibt es noch), und eine Sicherung davon ließe sich nicht zurückspielen. Schließe die Datenumstellung ab oder spiel die Sicherung aus ihrem Schritt 2 zurück. Es wurde nichts verändert.';
    let blobs: Blob[];
    beforeEach(() => {
        blobs = [];
        Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn((b: Blob) => (blobs.push(b), 'blob:x/1')) });
    });

    it('a half-migrated instance (settings already v2, the old marker still there) gets its own text (I3)', async () => {
        const { wrapper } = await start({
            ...FULL,
            publicKey: pem,
            categories: [...FULL.categories, 'setupCompleted'] as typeof FULL.categories,
            values: [{ categoryId: SETUP_COMPLETED_ID, value: { setupCompleted: true } }],
        });
        await click(wrapper, 'Sicherung herunterladen');
        expect(blobs).toHaveLength(0);
        expect(wrapper.find('main .ceu-banner--error').text()).toBe(HALF_MIGRATED);
    });
});

describe('the setup with the support of the old installation', () => {
    it('says on the backend step that an old installation should have got the data migration instead (Q3b)', async () => {
        const h = await start({ path: '/', operator: true, settings: null, access: null, backendUnconfigured: true });
        expect(h.wrapper.find('.cps-setup__old-installation').text()).toBe(
            'Aktualisierst du eine alte CtPassStore-Installation? Dann hätte statt der Einrichtung die „Datenumstellung“ erscheinen müssen. Hör hier auf und prüf, was in der Kategorie „settings“ steht und wer sie in ChurchTools ändern darf.',
        );
    });
});
