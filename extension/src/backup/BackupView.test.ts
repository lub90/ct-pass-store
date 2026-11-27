/**
 * App layer (mounted): „Sicherung“ over the fake ChurchTools. The operator downloads one file; others get the banner.
 */
import type { VueWrapper } from '@vue/test-utils';
import forge from 'node-forge';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACCESS, ACCESS_ID, ENCRYPTION_ID, ORIGIN, SETTINGS, SETTINGS_ID, SETUP_COMPLETED_ID, STORE_ID, answer, button, cleanup, click, dialog, permissions, settle, start } from '../views/settings/settings-harness';
import { keyFingerprint } from '../admin/machine-clients';
import { rsaKeyFingerprint } from '../crypto/fingerprint';
import { planRestore } from './plan';
import { executeRestore, RestoreError } from './restore';

// The throttle (9 per second) is tested in throttle.test.ts and restore.test.ts; here it would only slow the page down.
vi.mock('./throttle', () => ({ throttle: () => <T>(call: () => Promise<T>) => call() }));
const real = vi.hoisted(() => ({ plan: null as typeof planRestore | null }));
vi.mock('./plan', async (original) => {
    const actual = await original<typeof import('./plan')>();
    real.plan = actual.planRestore;
    return { ...actual, planRestore: vi.fn(actual.planRestore) };
});
vi.mock('./restore', async (original) => {
    const actual = await original<typeof import('./restore')>();
    return { ...actual, executeRestore: vi.fn(actual.executeRestore) };
});
const planSpy = vi.mocked(planRestore);
const realPlan: typeof planRestore = (file, current) => real.plan!(file, current);
const restoreSpy = vi.mocked(executeRestore);

afterEach(cleanup);

const HALF_MIGRATED = 'Die Sicherung wird nicht angeboten: Die Datenumstellung ist nur zum Teil gelaufen (die Einstellungen sind schon im neuen Format, die Marke der alten Version gibt es noch), und eine Sicherung davon ließe sich nicht zurückspielen. Schließe die Datenumstellung ab oder spiel die Sicherung aus ihrem Schritt 2 zurück. Es wurde nichts verändert.';
const NEEDS_OPERATOR = 'Diese Seite ist nur für Betreiber: Super-Admins, die sich selbst „Ansehen“ und „Eigene Kategorien erstellen“ für CtPassStore gegeben haben.';
const FULL = { path: '/settings/backup', operator: true, categories: ['settings', 'access', 'encryptionSettings', 'passwordStore'] as ('settings' | 'access' | 'encryptionSettings' | 'passwordStore')[], publicKey: 'PEM',
    // The operator may create values everywhere, but reads only settings and access: the backup grants the rest.
    permissions: { ...permissions({ operator: true }), 'view custom category': [11, 12, 13, 14], 'create custom data': [11, 12, 13, 14] },
};

let blobs: Blob[];
let clicked: string[];
let revoked: string[];
beforeEach(() => {
    restoreSpy.mockClear();
    blobs = [];
    clicked = [];
    revoked = [];
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn((b: Blob) => (blobs.push(b), 'blob:x/1')) });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn((u: string) => void revoked.push(u)) });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
        clicked.push(this.download);
    });
});

describe('„Sicherung“', () => {
    it('shows the "keep it in a safe place" text and downloads exactly one file with every category', async () => {
        const { wrapper, fakeCt } = await start({ ...FULL, publicKey: pem });
        await fakeCt.createValue(7, STORE_ID, JSON.stringify({ personId: 5, secondaryPwd: 'AAAA' }));
        expect(wrapper.find('main').text()).toContain('Bewahre die Datei an einem sicheren Ort auf.');
        expect(wrapper.find('main').text()).toContain('keine Geheimnisse');
        expect(blobs).toHaveLength(0);
        await click(wrapper, 'Sicherung herunterladen');
        expect(blobs).toHaveLength(1);
        expect(blobs[0]!.type).toBe('application/json');
        expect(clicked).toHaveLength(1);
        expect(clicked[0]).toMatch(/^ctpassstore-backup-ct\.example-\d{4}-\d{2}-\d{2}\.json$/);
        const file = JSON.parse(await blobs[0]!.text()) as Record<string, unknown>;
        expect(file).toMatchObject({
            format: 'ctpassstore-backup',
            formatVersion: 1,
            layout: 'v2',
            instance: new URL(ORIGIN).host,
            categories: { settings: [SETTINGS], access: [ACCESS], encryptionSettings: [{ publicKey: pem }], passwordStore: [{ personId: 5, secondaryPwd: 'AAAA' }] },
        });
        expect(wrapper.find('main').text()).toContain('Die Sicherung wurde heruntergeladen.');
        await new Promise((r) => setTimeout(r, 5));
        expect(revoked).toEqual(['blob:x/1']);
    });

    it('shows an error and downloads nothing when a stored value is not JSON', async () => {
        const { wrapper, fakeCt } = await start(FULL);
        await fakeCt.createValue(7, STORE_ID, 'not json {');
        await click(wrapper, 'Sicherung herunterladen');
        expect(blobs).toHaveLength(0);
        expect(wrapper.find('main .ceu-banner--error').text()).toContain('„passwordStore“');
        expect(button(wrapper, 'Sicherung herunterladen')?.attributes('disabled')).toBeUndefined();
    });

    it('a file the restore would refuse is not offered: the category is named, no download (I3)', async () => {
        const { wrapper } = await start({ ...FULL, publicKey: 'NOT-A-KEY' });
        await click(wrapper, 'Sicherung herunterladen');
        expect(blobs).toHaveLength(0);
        expect(wrapper.find('main .ceu-banner--error').text()).toBe('Die Sicherung wird nicht angeboten: Beim Zurückspielen würde sie abgelehnt, weil die Kategorie „encryptionSettings“ nicht zum Format passt. Es wurde nichts verändert. Prüfe den Wert in ChurchTools.');
        expect(wrapper.find('main').text()).not.toContain('Die Sicherung wurde heruntergeladen.');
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

    it('differing duplicates in settings name the category and ask to resolve them (I3)', async () => {
        const { wrapper, fakeCt } = await start({ ...FULL, publicKey: pem });
        await fakeCt.createValue(7, SETTINGS_ID, JSON.stringify({ ...SETTINGS, passwordLength: 20 }));
        await click(wrapper, 'Sicherung herunterladen');
        expect(blobs).toHaveLength(0);
        expect(wrapper.find('main .ceu-banner--error').text()).toContain('„settings“ enthält mehrere unterschiedliche Werte');
    });

    it('a plain user gets the banner', async () => {
        const { wrapper } = await start({ path: '/settings/backup', admin: false });
        expect(wrapper.find('main .ceu-banner--warning').text()).toBe(NEEDS_OPERATOR);
        expect(button(wrapper, 'Sicherung herunterladen')).toBeUndefined();
    });

    it('an admin who is not the operator gets the banner', async () => {
        const { wrapper } = await start({ path: '/settings/backup', operator: false });
        expect(wrapper.find('main .ceu-banner--warning').text()).toBe(NEEDS_OPERATOR);
        expect(button(wrapper, 'Sicherung herunterladen')).toBeUndefined();
    });
});

// --- Restore (wizard spec 8.2, 8.3; task C5) ---------------------------------------------------------------------------

const RESTORE = {
    hint: 'Spiel die Sicherung außerhalb des Web-Cron-Zeitfensters zurück: Das Backend kann nicht melden, ob gerade aufgeräumt wird.',
    start: 'Sicherung zurückspielen',
    newer: 'Diese Sicherung stammt von einer neueren Version. Aktualisiere zuerst die Erweiterung.',
    again: 'Du kannst die Sicherung mit derselben Datei erneut zurückspielen.',
    reconnect: 'Backend neu verbinden',
    migration: 'Die Erweiterung ist jetzt im Zustand „Datenumstellung nötig“. Als Nächstes kommt die Datenumstellung.',
    startMigration: 'Datenumstellung jetzt starten',
};

const SELF_TEST_LATER = 'Der Selbsttest läuft nach dem Neuladen der Seite, unter „Backend & Status“.';
const SERVICE_USER = 2900;
const USERS_ROLE = 400;
const ADMINS_ROLE = 410;
const RESTORED_ACCESS = { ...ACCESS, serviceUser: { personId: SERVICE_USER, createdBySetup: true } };
const PERSONS = [{ id: SERVICE_USER, firstName: 'CtPassStore', lastName: 'API', cmsUserId: 'ctpassstore-api' }];
/** The setup's groups with one role each; ChurchTools still has them (they survive a reinstall), without the module's rights. */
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

let pem: string;
beforeAll(() => {
    pem = forge.pki.publicKeyToPem(forge.pki.rsa.generateKeyPair({ bits: 4096, e: 0x10001 }).publicKey);
}, 120_000);

const ENTRY = { personId: 5, secondaryPwd: 'QUJDRA==' };
const backupOf = (categories: Record<string, unknown[]>, extra: Record<string, unknown> = {}) => ({
    format: 'ctpassstore-backup',
    formatVersion: 1,
    layout: 'v2',
    createdAt: '2026-11-15T10:00:00.000Z',
    instance: 'ct.example',
    extensionVersion: '0.1.0',
    categories,
    ...extra,
});
const v2File = () => backupOf({ settings: [SETTINGS], access: [RESTORED_ACCESS], encryptionSettings: [{ publicKey: pem }], passwordStore: [ENTRY, ENTRY] });

/** Hands a file to the page's file input; returns a spy on the file's `text()`. */
async function pickFile(wrapper: VueWrapper, content: unknown, size?: number) {
    const file = new File([typeof content === 'string' ? content : JSON.stringify(content)], 'backup.json', { type: 'application/json' });
    if (size !== undefined) Object.defineProperty(file, 'size', { value: size });
    const read = vi.spyOn(file, 'text');
    const input = wrapper.find<HTMLInputElement>('main input[type="file"]');
    Object.defineProperty(input.element, 'files', { configurable: true, value: [file] });
    await input.trigger('change');
    await settle();
    return read;
}

async function typeHost(wrapper: VueWrapper, text: string): Promise<void> {
    await wrapper.find<HTMLInputElement>('main .cps-restore__host input').setValue(text);
    await settle();
}

/** Picks the file, types the host and checks the key box when shown, then starts the restore. */
async function restore(wrapper: VueWrapper, file: unknown): Promise<void> {
    await pickFile(wrapper, file);
    if (wrapper.find('main .cps-restore__host input').exists()) await typeHost(wrapper, 'ct.example');
    const key = wrapper.find<HTMLInputElement>('main .cps-restore__key input[type="checkbox"]');
    if (key.exists()) await key.setValue(true);
    await settle();
    await click(wrapper, RESTORE.start);
    await settle();
}

const parsed = async (fakeCt: { values: (m: number, c: number) => Promise<{ value: string }[]> }, categoryId: number) => (await fakeCt.values(7, categoryId)).map((x) => JSON.parse(x.value) as unknown);
const restoreButton = (wrapper: VueWrapper) => button(wrapper, RESTORE.start);

describe('„Sicherung“: restore', () => {
    it('tells the operator to restore outside the web-cron window before anything starts', async () => {
        const { wrapper } = await start(RESTORE_START);
        expect(wrapper.find('main').text()).toContain(RESTORE.hint);
        expect(wrapper.find('main input[type="file"]').exists()).toBe(true);
    });

    it('refuses a file above 20 MB before reading it, and writes nothing', async () => {
        const { wrapper, writes } = await start(RESTORE_START);
        const read = await pickFile(wrapper, v2File(), 20 * 1024 * 1024 + 1);
        expect(read).not.toHaveBeenCalled();
        expect(wrapper.find('main .ceu-banner--error').text()).toContain('20 MB');
        expect(restoreButton(wrapper)).toBeUndefined();
        expect(writes).toEqual([]);
    });

    it('reads a file of exactly 20 MB', async () => {
        const { wrapper } = await start(RESTORE_START);
        const read = await pickFile(wrapper, v2File(), 20 * 1024 * 1024);
        expect(read).toHaveBeenCalled();
    });

    it('shows the first problem of an invalid file and writes nothing', async () => {
        const { wrapper, writes } = await start(RESTORE_START);
        await pickFile(wrapper, backupOf({ passwordStore: [ENTRY, { personId: 0, secondaryPwd: 'QUJDRA==' }] }));
        const error = wrapper.find('main .ceu-banner--error').text();
        expect(error).toContain('„passwordStore“');
        expect(error).toContain('Wert 2');
        expect(error).toContain('Es wurde nichts geschrieben.');
        expect(restoreButton(wrapper)).toBeUndefined();
        expect(writes).toEqual([]);
    });

    it('refuses a backup of a newer version with the spec text', async () => {
        const { wrapper, writes } = await start(RESTORE_START);
        await pickFile(wrapper, backupOf({}, { formatVersion: 2 }));
        expect(wrapper.find('main .ceu-banner--error').text()).toBe(RESTORE.newer);
        await pickFile(wrapper, backupOf({ settings: [{ ...SETTINGS, schema: 3 }] }));
        expect(wrapper.find('main .ceu-banner--error').text()).toBe(RESTORE.newer);
        expect(writes).toEqual([]);
    });

    it('compares per category: what is there now and what the file writes, or unchanged', async () => {
        const { wrapper, fakeCt } = await start(RESTORE_START);
        await fakeCt.createValue(7, STORE_ID, JSON.stringify(ENTRY));
        await pickFile(wrapper, backupOf({ settings: [SETTINGS], passwordStore: [ENTRY, ENTRY, ENTRY] }));
        const rows = wrapper.findAll('main .cps-restore__compare tbody tr').map((r) => r.findAll('td').map((c) => c.text()));
        expect(rows).toEqual([
            ['Einstellungen (settings)', '1', '1'],
            ['Zugriff (access)', '1', 'bleibt unverändert'],
            ['Öffentlicher Schlüssel (encryptionSettings)', '1', '0'],
            ['Verschlüsselte Einträge (passwordStore)', '1', '3'],
        ]);
        expect(wrapper.find('main').text()).not.toContain('umgewandelt');
        expect(wrapper.find('main').text()).not.toContain('nicht von dieser Instanz');
    });

    it('says „umgewandelt von Version n“ for a converted category', async () => {
        planSpy.mockImplementationOnce((file, current) => ({ ...realPlan(file, current), converted: [{ category: 'access', fromSchema: 1 }] }));
        const { wrapper } = await start(RESTORE_START);
        await pickFile(wrapper, v2File());
        const access = wrapper.findAll('main .cps-restore__compare tbody tr').find((r) => r.text().includes('(access)'))!;
        expect(access.text()).toContain('umgewandelt von Version 1');
        const settings = wrapper.findAll('main .cps-restore__compare tbody tr').find((r) => r.text().includes('(settings)'))!;
        expect(settings.text()).not.toContain('umgewandelt');
    });

    it('warns about a backup of another instance with both hosts; the typed host is this instance’s', async () => {
        const { wrapper } = await start(RESTORE_START);
        await pickFile(wrapper, { ...v2File(), instance: 'andere.church.tools' });
        expect(wrapper.find('main .ceu-banner--warning').text()).toContain('andere.church.tools');
        expect(wrapper.find('main .ceu-banner--warning').text()).toContain('ct.example');
        expect(wrapper.find('main .cps-restore__host').text()).toContain('ct.example');
        await typeHost(wrapper, 'andere.church.tools');
        await wrapper.find<HTMLInputElement>('main .cps-restore__key input[type="checkbox"]').setValue(true);
        expect(restoreButton(wrapper)?.attributes('disabled')).toBeDefined();
    });

    it('keeps the button off until the host is typed (trimmed, any case)', async () => {
        const { wrapper, writes } = await start(RESTORE_START);
        await pickFile(wrapper, v2File());
        await wrapper.find<HTMLInputElement>('main .cps-restore__key input[type="checkbox"]').setValue(true);
        expect(restoreButton(wrapper)?.attributes('disabled')).toBeDefined();
        await typeHost(wrapper, 'ct.exampl');
        expect(restoreButton(wrapper)?.attributes('disabled')).toBeDefined();
        restoreButton(wrapper)!.element.click();
        await settle();
        expect(writes).toEqual([]);
        await typeHost(wrapper, '  CT.Example ');
        expect(restoreButton(wrapper)?.attributes('disabled')).toBeUndefined();
    });

    it('a different public key needs its own confirmation naming the entries that become unreadable', async () => {
        const { wrapper, fakeCt } = await start(RESTORE_START);
        await fakeCt.createValue(7, STORE_ID, JSON.stringify(ENTRY));
        await fakeCt.createValue(7, STORE_ID, JSON.stringify(ENTRY));
        await fakeCt.createValue(7, STORE_ID, JSON.stringify(ENTRY));
        await pickFile(wrapper, v2File());
        expect(wrapper.find('main .cps-restore__key').text()).toContain('3 gespeicherte Einträge');
        await typeHost(wrapper, 'ct.example');
        expect(restoreButton(wrapper)?.attributes('disabled')).toBeDefined();
        await wrapper.find<HTMLInputElement>('main .cps-restore__key input[type="checkbox"]').setValue(true);
        await settle();
        expect(restoreButton(wrapper)?.attributes('disabled')).toBeUndefined();
    });

    it('the same public key needs no key confirmation', async () => {
        const { wrapper } = await start({ ...RESTORE_START, publicKey: 'PEM' });
        planSpy.mockImplementationOnce((file, current) => ({ ...realPlan(file, current), keyChange: null }));
        await pickFile(wrapper, v2File());
        expect(wrapper.find('main .cps-restore__key').exists()).toBe(false);
    });

    it('a changed backendUrl goes through the warning dialog of „Backend & Status“; cancelling writes nothing', async () => {
        const { wrapper, writes } = await start(RESTORE_START);
        await restore(wrapper, backupOf({ settings: [{ ...SETTINGS, backendUrl: 'https://neu.example' }] }));
        expect(dialog()?.textContent).toContain('Backend-Adresse ändern?');
        expect(dialog()?.textContent).toContain('https://neu.example');
        expect(dialog()?.textContent).toContain('Bisher: https://pw.example');
        await answer('Abbrechen');
        expect(writes).toEqual([]);
    });

    it('a confirmed backendUrl change is written', async () => {
        const { wrapper, fakeCt } = await start(RESTORE_START);
        await restore(wrapper, backupOf({ settings: [{ ...SETTINGS, backendUrl: 'https://neu.example' }] }));
        await answer('Adresse ändern');
        await settle();
        expect(await parsed(fakeCt, SETTINGS_ID)).toEqual([{ ...SETTINGS, backendUrl: 'https://neu.example', revision: SETTINGS.revision + 1 }]);
    });

    it('refuses an address with an IDN host before any write, naming the category (F2)', async () => {
        const { wrapper, writes, fakeCt } = await start(RESTORE_START);
        const deletes = vi.spyOn(fakeCt, 'deleteValue');
        await pickFile(wrapper, backupOf({ settings: [{ ...SETTINGS, backendUrl: 'https://p\u0430ypal.example' }], passwordStore: [ENTRY] }));
        const error = wrapper.find('main .ceu-banner--error').text();
        expect(error).toContain('„settings“');
        expect(error).toContain('wie der Browser ihn verwendet');
        expect(error).toContain('Es wurde nichts geschrieben.');
        expect(restoreButton(wrapper)).toBeUndefined();
        expect(wrapper.find('main .cps-restore__compare').exists()).toBe(false);
        expect(restoreSpy).not.toHaveBeenCalled();
        expect(deletes).not.toHaveBeenCalled();
        expect(writes).toEqual([]);
    });

    it('refuses an address with invisible characters before any write', async () => {
        const { wrapper, writes } = await start(RESTORE_START);
        await pickFile(wrapper, backupOf({ settings: [{ ...SETTINGS, backendUrl: 'https://pw\u200B.example' }] }));
        expect(wrapper.find('main .ceu-banner--error').text()).toContain('unsichtbare Zeichen');
        expect(restoreSpy).not.toHaveBeenCalled();
        expect(writes).toEqual([]);
    });

    it('refuses a new machine-client name with bidi controls, naming the client', async () => {
        const { wrapper, writes } = await start(RESTORE_START);
        const evil = { id: 'report', name: 'evil\u202Eexe.', publicKeys: ['AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'], permissions: ['entries:read'], createdAt: '2026-11-01' };
        await pickFile(wrapper, backupOf({ access: [{ ...RESTORED_ACCESS, machineClients: [evil] }] }));
        const error = wrapper.find('main .ceu-banner--error').text();
        expect(error).toContain('„report“');
        expect(error).toContain('„access“');
        expect(restoreSpy).not.toHaveBeenCalled();
        expect(writes).toEqual([]);
    });

    it('refuses a file with two differing settings values, asking to resolve the duplicates first (F7)', async () => {
        const { wrapper, writes } = await start(RESTORE_START);
        await pickFile(wrapper, backupOf({ settings: [SETTINGS, { ...SETTINGS, passwordLength: 20 }] }));
        const error = wrapper.find('main .ceu-banner--error').text();
        expect(error).toContain('„settings“');
        expect(error).toContain('Löse zuerst die Duplikate in ChurchTools auf');
        expect(error).toContain('Es wurde nichts geschrieben.');
        expect(restoreButton(wrapper)).toBeUndefined();
        expect(restoreSpy).not.toHaveBeenCalled();
        expect(writes).toEqual([]);
    });

    it('restores identical duplicates as one value: the collapsed one is planned and written', async () => {
        const { wrapper, fakeCt } = await start(RESTORE_START);
        await restore(wrapper, backupOf({ settings: [SETTINGS, SETTINGS], access: [RESTORED_ACCESS, RESTORED_ACCESS] }));
        const plan = planSpy.mock.results.at(-1)!.value as ReturnType<typeof planRestore>;
        expect(plan.writes.find((w) => w.category === 'settings')?.values).toEqual([{ ...SETTINGS, revision: SETTINGS.revision + 1 }]);
        expect(plan.writes.find((w) => w.category === 'access')?.values).toEqual([{ ...RESTORED_ACCESS, revision: ACCESS.revision + 1 }]);
        expect(wrapper.find('main').text()).toContain('Die Sicherung wurde zurückgespielt.');
        expect(await parsed(fakeCt, SETTINGS_ID)).toEqual([{ ...SETTINGS, revision: SETTINGS.revision + 1 }]);
        expect(await parsed(fakeCt, ACCESS_ID)).toEqual([{ ...RESTORED_ACCESS, revision: ACCESS.revision + 1 }]);
    });

    it('does not write the retired v1 keys of a v2 file (adminUsers)', async () => {
        const { wrapper, fakeCt } = await start(RESTORE_START);
        await restore(wrapper, backupOf({ settings: [{ ...SETTINGS, adminUsers: [66], readAccessUsers: [67] }] }));
        expect(wrapper.find('main').text()).toContain('Die Sicherung wurde zurückgespielt.');
        expect(await parsed(fakeCt, SETTINGS_ID)).toEqual([{ ...SETTINGS, revision: SETTINGS.revision + 1 }]);
    });

    it('writes nothing when the operator check fails right before the writes', async () => {
        const { wrapper, writes, fakeCt } = await start(RESTORE_START);
        await pickFile(wrapper, v2File());
        await typeHost(wrapper, 'ct.example');
        await wrapper.find<HTMLInputElement>('main .cps-restore__key input[type="checkbox"]').setValue(true);
        fakeCt.setPermissions({ ...RESTORE_START.permissions, 'create custom category': false });
        await click(wrapper, RESTORE.start);
        expect(wrapper.find('main .ceu-banner--error').text()).toBe(NEEDS_OPERATOR);
        expect(writes).toEqual([]);
    });

    it('restores every category with a progress bar, grants the rights after a reinstall and runs the self-check', async () => {
        const h = await start(RESTORE_START);
        await h.fakeCt.createValue(7, STORE_ID, JSON.stringify({ personId: 9, secondaryPwd: 'WFla' }));
        await restore(h.wrapper, v2File());
        const bar = h.wrapper.find<HTMLProgressElement>('main progress');
        expect(bar.exists()).toBe(true);
        expect(bar.element.value).toBe(bar.element.max);
        expect(bar.element.max).toBeGreaterThan(0);
        expect(h.wrapper.find('main').text()).toContain('Die Sicherung wurde zurückgespielt.');
        expect(await parsed(h.fakeCt, STORE_ID)).toEqual([ENTRY, ENTRY]);
        expect(await parsed(h.fakeCt, ENCRYPTION_ID)).toEqual([{ publicKey: pem }]);
        // Revisions raised above the current ones and the file's (F8).
        expect(await parsed(h.fakeCt, ACCESS_ID)).toEqual([{ ...RESTORED_ACCESS, revision: ACCESS.revision + 1 }]);
        expect(await parsed(h.fakeCt, SETTINGS_ID)).toEqual([{ ...SETTINGS, revision: SETTINGS.revision + 1 }]);
        // Each group's role holds the module rights again (A1/A2 for admins, U1/U2 for users), read back.
        const authIds = async (domain: 'group_role' | 'person', id: number) => (await h.fakeCt.domainPermissions(domain, id)).map((r) => r.authId).sort();
        expect(await authIds('group_role', USERS_ROLE)).toEqual([2050, 2051, 2055]);
        expect(await authIds('group_role', ADMINS_ROLE)).toEqual([105, 2050, 2051, 2055]);
        // S1–S4 on the service user (its login is the wizard's: no question).
        expect(await authIds('person', SERVICE_USER)).toEqual([106, 107, 108, 109, 2050, 2051, 2055, 2056, 2057, 2058]);
        expect(dialog()).toBeNull();
        expect(h.wrapper.find('main .cps-restore-rights').text()).toContain('Rechte der Gruppe „Nutzer“ vergeben.');
        expect(h.wrapper.find('main .cps-restore-rights').text()).toContain('Rechte des Dienstnutzers ctpassstore-api vergeben.');
        expect(h.selfTests).toEqual([undefined]);
        expect(h.wrapper.find('main .cps-restore-rights').text()).toContain('Selbsttest des Backends:');
        expect(button(h.wrapper, RESTORE.reconnect)).toBeUndefined();
        expect(h.wrapper.find('main a[href$="/settings/setup"]').exists()).toBe(false);
    });

    it('a real reinstall: no categories (setup-needed), the operator opens the page, restores and the rights come back', async () => {
        const h = await start({ ...GROUPS, persons: PERSONS, path: '/settings/backup', operator: true, settings: null, access: null, categories: [] });
        expect(h.wrapper.find('.cps-setup').exists()).toBe(false);
        await restore(h.wrapper, v2File());
        // Nothing names a backend now: setting the file's address goes through the warning dialog.
        expect(dialog()?.textContent).toContain('Bisher: keine');
        await answer('Adresse ändern');
        expect(h.wrapper.find('main').text()).toContain('Die Sicherung wurde zurückgespielt.');
        const ids = Object.fromEntries((await h.fakeCt.categories(7)).map((c) => [c.name, c.id]));
        expect(await parsed(h.fakeCt, ids.access!)).toEqual([{ ...RESTORED_ACCESS, revision: RESTORED_ACCESS.revision + 1 }]);
        expect(await parsed(h.fakeCt, ids.passwordStore!)).toEqual([ENTRY, ENTRY]);
        const viewData = (await h.fakeCt.domainPermissions('group_role', USERS_ROLE)).find((r) => r.authId === 2055);
        expect(viewData?.dataId).toEqual([ids.settings]);
        expect((await h.fakeCt.domainPermissions('group_role', ADMINS_ROLE)).find((r) => r.authId === 2055)?.dataId?.sort()).toEqual([ids.settings, ids.access].sort());
        expect((await h.fakeCt.domainPermissions('person', SERVICE_USER)).find((r) => r.authId === 2056)?.dataId).toEqual([ids.passwordStore]);
        expect(h.wrapper.find('main .cps-restore-rights').text()).toContain('Rechte des Dienstnutzers ctpassstore-api vergeben.');
        // The app started without a backend address, so there is no login for it: no self-check (it would fail without
        // a token) and no reconnect; the check comes after the page reload.
        expect(h.selfTests).toEqual([]);
        expect(h.wrapper.find('main .cps-restore-rights').text()).toContain(SELF_TEST_LATER);
        expect(h.wrapper.find('main a[href$="/settings/setup"]').exists()).toBe(false);
        // The app is still `setup-needed` in this tab: the page asks for a reload.
        expect(button(h.wrapper, 'Seite neu laden')).toBeDefined();
    });

    it('a changed backend address is never contacted before the reload: no self-check, no reconnect', async () => {
        const h = await start(RESTORE_START);
        await restore(h.wrapper, backupOf({ settings: [{ ...SETTINGS, backendUrl: 'https://neu.example' }], access: [RESTORED_ACCESS] }));
        await answer('Adresse ändern');
        await settle();
        expect(h.wrapper.find('main').text()).toContain('Die Sicherung wurde zurückgespielt.');
        expect(h.backendUrls).not.toContain('https://neu.example');
        expect(h.selfTests).toEqual([]);
        expect(h.wrapper.find('main .cps-restore-rights').text()).toContain(SELF_TEST_LATER);
        expect(h.wrapper.find('main a[href$="/settings/setup"]').exists()).toBe(false);
        expect(button(h.wrapper, 'Seite neu laden')).toBeDefined();
    });

    it('a layout-2 restore reloads the app’s settings instead of asking for a page reload', async () => {
        const h = await start(RESTORE_START);
        await pickFile(h.wrapper, v2File());
        await typeHost(h.wrapper, 'ct.example');
        await h.wrapper.find<HTMLInputElement>('main .cps-restore__key input[type="checkbox"]').setValue(true);
        const before = h.storeReads.settings;
        await click(h.wrapper, RESTORE.start);
        expect(h.storeReads.settings).toBe(before + 1);
        expect(button(h.wrapper, 'Seite neu laden')).toBeUndefined();
    });

    it('grants nothing when the rights are still there (no reinstall)', async () => {
        const h = await start(RESTORE_START);
        await restore(h.wrapper, v2File());
        const before = await h.fakeCt.domainPermissions('group_role', USERS_ROLE);
        expect(before.length).toBeGreaterThan(0);
        const apply = vi.spyOn(h.fakeCt, 'applyPermissions');
        const wrapper = await h.remount();
        await restore(wrapper, v2File());
        h.wrapper = wrapper;
        expect(await h.fakeCt.domainPermissions('group_role', USERS_ROLE)).toEqual(before);
        // Only the restore's own grants to the operator (O1, read rights), never a group role or the service user.
        for (const [changes] of apply.mock.calls) for (const c of changes) expect(c).toMatchObject({ domainType: 'person', domainId: 1 });
        expect(h.wrapper.find('main .cps-restore-rights').text()).toContain('Die Rechte der Gruppen und des Dienstnutzers sind vorhanden.');
    });

    it('a restored service user whose login isn’t the wizard’s gets S1–S4 only after the named confirmation', async () => {
        const h = await start({ ...RESTORE_START, persons: [{ id: SERVICE_USER, firstName: 'Fremde', lastName: 'Person', cmsUserId: 'fremd' }] });
        await restore(h.wrapper, v2File());
        expect(dialog()?.textContent).toContain('Fremde Person');
        expect(dialog()?.textContent).toContain('fremd');
        expect(await h.fakeCt.domainPermissions('person', SERVICE_USER)).toEqual([]);
        await answer('Rechte geben');
        expect((await h.fakeCt.domainPermissions('person', SERVICE_USER)).length).toBeGreaterThan(0);
    });

    it('declining the foreign service user grants it nothing and offers the reconnect', async () => {
        const h = await start({ ...RESTORE_START, persons: [{ id: SERVICE_USER, firstName: 'Fremde', lastName: 'Person', cmsUserId: 'fremd' }] });
        await restore(h.wrapper, v2File());
        await answer('Abbrechen');
        expect(await h.fakeCt.domainPermissions('person', SERVICE_USER)).toEqual([]);
        expect(h.wrapper.find('main a[href$="/settings/setup"]').text()).toBe(RESTORE.reconnect);
    });

    it('a service user with rights the backend refuses gets nothing', async () => {
        const h = await start({ ...RESTORE_START, persons: [{ ...PERSONS[0]!, statusId: 1 }], statusSecurityLevels: { 1: 3 } });
        await restore(h.wrapper, v2File());
        expect(await h.fakeCt.domainPermissions('person', SERVICE_USER)).toEqual([]);
        expect(h.wrapper.find('main .cps-restore-rights .ceu-banner--error').text()).toContain('security level person');
        expect(h.wrapper.find('main a[href$="/settings/setup"]').text()).toBe(RESTORE.reconnect);
    });

    it('a failing self-check offers „Backend neu verbinden“', async () => {
        const h = await start({ ...RESTORE_START, selfTest: () => Promise.reject(new Error('down')) });
        await restore(h.wrapper, v2File());
        const link = h.wrapper.find('main a[href$="/settings/setup"]');
        expect(link.text()).toBe(RESTORE.reconnect);
        await link.trigger('click');
        await settle();
        expect(h.router.currentRoute.value.path).toBe('/settings/setup');
    });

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

    it('a stopped write names the category and the values written, and says it can run again', async () => {
        const h = await start({ ...RESTORE_START, failDelete: true });
        await h.fakeCt.createValue(7, STORE_ID, JSON.stringify(ENTRY));
        await restore(h.wrapper, v2File());
        const error = h.wrapper.find('main .ceu-banner--error').text();
        expect(error).toContain('„encryptionSettings“');
        expect(error).toContain('0 Werte');
        expect(error).toContain(RESTORE.again);
        expect(h.wrapper.find('main .cps-restore-rights').exists()).toBe(false);
    });

    it('a failed preparation names no category as touched', async () => {
        restoreSpy.mockRejectedValueOnce(new RestoreError(-1, 'encryptionSettings', 0, 'prepare'));
        const h = await start(RESTORE_START);
        await restore(h.wrapper, v2File());
        const error = h.wrapper.find('main .ceu-banner--error').text();
        expect(error).toContain('Es wurde noch kein Wert geschrieben.');
        expect(error).not.toContain('encryptionSettings');
        expect(error).toContain(RESTORE.again);
    });
});

// --- The confirmation shows what changes in access and the key (security review F1, m17) ------------------------------

describe('„Sicherung“: restore shows what changes in access (F1)', () => {
    const keyOf = (n: number) => Buffer.alloc(32, n).toString('base64url');
    const client = (id: string, n: number, over: Record<string, unknown> = {}) => ({ id, name: `Client ${id}`, publicKeys: [keyOf(n)], permissions: ['entries:read'], createdAt: '2026-11-01', ...over });
    const accessRow = (wrapper: VueWrapper, part: string) => wrapper.find(`main .cps-restore__access [data-part="${part}"]`);
    const ATTACKER = { id: 66, name: 'Fremde Admins', memberIds: [1, 5, 6] };
    const START = { ...RESTORE_START, groups: [...GROUPS.groups, ATTACKER], viewGroupIds: [40] };

    it('shows a different admins group with its id, name and active member count, marked as a change, before the typed host', async () => {
        const { wrapper } = await start(START);
        await pickFile(wrapper, backupOf({ access: [{ ...RESTORED_ACCESS, groups: { ...RESTORED_ACCESS.groups, admins: { groupId: 66, createdBySetup: false } } }] }));
        const admins = accessRow(wrapper, 'admins');
        expect(admins.find('.cps-restore__now').text()).toContain('ID 41');
        expect(admins.find('.cps-restore__now').text()).toContain('CtPassStore Admins');
        expect(admins.find('.cps-restore__now').text()).toContain('1 Mitglied');
        expect(admins.find('.cps-restore__file').text()).toContain('ID 66');
        expect(admins.find('.cps-restore__file').text()).toContain('Fremde Admins');
        expect(admins.find('.cps-restore__file').text()).toContain('3 Mitglieder');
        expect(admins.find('.cps-restore__file bdi').text()).toBe('Fremde Admins');
        expect(admins.text()).toContain('ändert sich');
        expect(accessRow(wrapper, 'users').text()).not.toContain('ändert sich');
        // Shown before the typed host: the section comes first in the page.
        const html = wrapper.find('main').html();
        expect(html.indexOf('cps-restore__access')).toBeLessThan(html.indexOf('cps-restore__host'));
    });

    it('the restore can start only once the names of a changed access are looked up (N1)', async () => {
        const h = await start(START);
        let release: () => void = () => undefined;
        const real = h.ct.group.bind(h.ct);
        vi.spyOn(h.ct, 'group').mockImplementation(async (id) => {
            if (id === 66) await new Promise<void>((resolve) => (release = resolve));
            return real(id);
        });
        await pickFile(h.wrapper, backupOf({ access: [{ ...RESTORED_ACCESS, groups: { ...RESTORED_ACCESS.groups, admins: { groupId: 66, createdBySetup: false } } }] }));
        await typeHost(h.wrapper, 'ct.example');
        expect(accessRow(h.wrapper, 'admins').find('.cps-restore__file').text()).not.toContain('Fremde Admins');
        expect(restoreButton(h.wrapper)?.attributes('disabled')).toBeDefined();
        release();
        await settle();
        expect(accessRow(h.wrapper, 'admins').find('.cps-restore__file').text()).toContain('Fremde Admins');
        expect(restoreButton(h.wrapper)?.attributes('disabled')).toBeUndefined();
    });

    it('a lookup that fails counts as settled („unbekannt“): the restore can start', async () => {
        const h = await start(START);
        vi.spyOn(h.ct, 'group').mockRejectedValue(new Error('network'));
        await pickFile(h.wrapper, backupOf({ access: [{ ...RESTORED_ACCESS, groups: { ...RESTORED_ACCESS.groups, admins: { groupId: 66, createdBySetup: false } } }] }));
        await typeHost(h.wrapper, 'ct.example');
        expect(restoreButton(h.wrapper)?.attributes('disabled')).toBeUndefined();
    });

    it('a group the operator may not read shows „unbekannte Gruppe“ and the page still works', async () => {
        const { wrapper } = await start({ ...START, viewGroupIds: [] });
        await pickFile(wrapper, v2File());
        expect(accessRow(wrapper, 'users').find('.cps-restore__file').text()).toContain('ID 40');
        expect(accessRow(wrapper, 'users').find('.cps-restore__file').text()).toContain('unbekannte Gruppe');
        expect(accessRow(wrapper, 'admins').find('.cps-restore__file').text()).toContain('CtPassStore Admins');
        expect(wrapper.find('main .ceu-banner--error').exists()).toBe(false);
        await typeHost(wrapper, 'ct.example');
        await wrapper.find<HTMLInputElement>('main .cps-restore__key input[type="checkbox"]').setValue(true);
        await settle();
        expect(restoreButton(wrapper)?.attributes('disabled')).toBeUndefined();
    });

    it('a group ChurchTools does not know shows „unbekannte Gruppe“', async () => {
        const { wrapper } = await start(START);
        await pickFile(wrapper, backupOf({ access: [{ ...RESTORED_ACCESS, groups: { ...RESTORED_ACCESS.groups, users: { groupId: 999, createdBySetup: true } } }] }));
        expect(accessRow(wrapper, 'users').find('.cps-restore__file').text()).toContain('ID 999');
        expect(accessRow(wrapper, 'users').find('.cps-restore__file').text()).toContain('unbekannte Gruppe');
    });

    it('a new machine client appears with its id, name, creator and key fingerprint', async () => {
        const { wrapper } = await start({ ...START, persons: [...PERSONS, { id: 5, firstName: 'Eve', lastName: 'Evil' }] });
        await pickFile(wrapper, backupOf({ access: [{ ...RESTORED_ACCESS, machineClients: [client('radius-evil', 7, { name: 'RADIUS', createdBy: 5 })] }] }));
        const added = wrapper.findAll('main .cps-restore__clients-added li');
        expect(added).toHaveLength(1);
        expect(added[0]!.find('bdi').text()).toBe('RADIUS');
        expect(added[0]!.text()).toContain('radius-evil');
        expect(added[0]!.text()).toContain('darf lesen');
        expect(added[0]!.text()).toContain('Eve Evil');
        expect(added[0]!.find('code').text()).toBe(keyFingerprint(Buffer.alloc(32, 7)));
    });

    it('a removed machine client appears too; unchanged ones are counted', async () => {
        const now = { ...RESTORED_ACCESS, machineClients: [client('keep', 1), client('old', 2)] };
        const { wrapper } = await start({ ...START, access: now });
        await pickFile(wrapper, backupOf({ access: [{ ...now, machineClients: [client('keep', 1)] }] }));
        const removed = wrapper.findAll('main .cps-restore__clients-removed li');
        expect(removed).toHaveLength(1);
        expect(removed[0]!.text()).toContain('old');
        expect(removed[0]!.find('code').text()).toBe(keyFingerprint(Buffer.alloc(32, 2)));
        expect(wrapper.find('main .cps-restore__clients-added').exists()).toBe(false);
        expect(wrapper.find('main .cps-restore__clients-unchanged').text()).toContain('1 Maschinen-Client bleibt unverändert');
    });

    it('a client with the same id and another key is shown as changed, with the key from the file', async () => {
        const now = { ...RESTORED_ACCESS, machineClients: [client('radius', 1)] };
        const { wrapper } = await start({ ...START, access: now });
        await pickFile(wrapper, backupOf({ access: [{ ...now, machineClients: [client('radius', 9)] }] }));
        const changed = wrapper.findAll('main .cps-restore__clients-changed li');
        expect(changed).toHaveLength(1);
        expect(changed[0]!.find('code').text()).toBe(keyFingerprint(Buffer.alloc(32, 9)));
    });

    it('a changed service user shows name and login of both', async () => {
        const persons = [...PERSONS, { id: 2901, firstName: 'Eve', lastName: 'Evil', cmsUserId: 'eve' }];
        const { wrapper } = await start({ ...START, persons, access: RESTORED_ACCESS });
        await pickFile(wrapper, backupOf({ access: [{ ...RESTORED_ACCESS, serviceUser: { personId: 2901, createdBySetup: false } }] }));
        const row = accessRow(wrapper, 'serviceUser');
        expect(row.find('.cps-restore__now').text()).toContain('CtPassStore API');
        expect(row.find('.cps-restore__now').text()).toContain('ctpassstore-api');
        expect(row.find('.cps-restore__file').text()).toContain('Eve Evil');
        expect(row.find('.cps-restore__file').text()).toContain('eve');
        expect(row.find('.cps-restore__file').text()).toContain('ID 2901');
        expect(row.text()).toContain('ändert sich');
    });

    it('a service user ChurchTools does not know shows „unbekannte Person“', async () => {
        const { wrapper } = await start(START);
        await pickFile(wrapper, backupOf({ access: [{ ...RESTORED_ACCESS, serviceUser: { personId: 3333, createdBySetup: false } }] }));
        expect(accessRow(wrapper, 'serviceUser').find('.cps-restore__file').text()).toContain('unbekannte Person');
        expect(accessRow(wrapper, 'serviceUser').find('.cps-restore__file').text()).toContain('ID 3333');
    });

    it('after a reinstall (no access now) everything in the file is shown as new', async () => {
        const { wrapper } = await start({ ...START, access: null });
        await pickFile(wrapper, backupOf({ access: [{ ...RESTORED_ACCESS, machineClients: [client('radius', 1)] }] }));
        expect(wrapper.find('main .cps-restore__access').text()).toContain('Jetzt ist kein Zugriff gespeichert');
        expect(accessRow(wrapper, 'admins').find('.cps-restore__now').text()).toBe('keine');
        expect(accessRow(wrapper, 'admins').text()).toContain('ändert sich');
        expect(accessRow(wrapper, 'serviceUser').find('.cps-restore__now').text()).toBe('keiner');
        expect(wrapper.findAll('main .cps-restore__clients-added li')).toHaveLength(1);
    });

    it('a v2 file without access says that no group rights are checked or granted (m17)', async () => {
        const { wrapper } = await start(START);
        await pickFile(wrapper, backupOf({ settings: [SETTINGS] }));
        expect(wrapper.find('main .cps-restore__no-access').text()).toBe('Die Datei enthält keinen Zugriff (access): Beim Zurückspielen werden keine Gruppenrechte geprüft oder vergeben.');
        expect(wrapper.find('main .cps-restore__access').exists()).toBe(false);
    });

    it('a v2 file without a backend address says the old setup marker stays (I1)', async () => {
        const { wrapper } = await start({ ...START, categories: [...FULL.categories, 'setupCompleted'] as typeof FULL.categories, values: [{ categoryId: SETUP_COMPLETED_ID, value: { setupCompleted: true } }] });
        await pickFile(wrapper, backupOf({ settings: [{ ...SETTINGS, backendUrl: undefined }] }));
        expect(wrapper.find('main .cps-restore__marker-kept').text()).toBe('Die Datei enthält keine Backend-Adresse, deshalb bleibt die Einrichtungsmarke der alten Version (setupCompleted) bestehen: Danach ist die Erweiterung weiter im Zustand „Datenumstellung nötig“.');
        await pickFile(wrapper, backupOf({ settings: [SETTINGS] }));
        expect(wrapper.find('main .cps-restore__marker-kept').exists()).toBe(false);
    });

    it('shows the key fingerprints of the file and now', async () => {
        const other = forge.pki.publicKeyToPem(forge.pki.rsa.generateKeyPair({ bits: 1024, e: 0x10001 }).publicKey);
        const { wrapper } = await start({ ...START, publicKey: other });
        await pickFile(wrapper, v2File());
        const key = wrapper.find('main .cps-restore__key-fingerprints');
        expect(key.find('.cps-restore__now').text()).toBe(rsaKeyFingerprint(other));
        expect(key.find('.cps-restore__file').text()).toBe(rsaKeyFingerprint(pem));
        expect(key.text()).toContain('ändert sich');
    });

    it('no key now is „keiner“; the same key is not marked as a change', async () => {
        const { wrapper } = await start({ ...START, categories: ['settings', 'access', 'encryptionSettings', 'passwordStore'], publicKey: undefined });
        await pickFile(wrapper, v2File());
        const key = wrapper.find('main .cps-restore__key-fingerprints');
        expect(key.find('.cps-restore__now').text()).toBe('keiner');
        expect(key.find('.cps-restore__file').text()).toBe(rsaKeyFingerprint(pem));
        cleanup();
        const same = await start({ ...START, publicKey: pem });
        await pickFile(same.wrapper, v2File());
        expect(same.wrapper.find('main .cps-restore__key-fingerprints').text()).not.toContain('ändert sich');
    });
});
