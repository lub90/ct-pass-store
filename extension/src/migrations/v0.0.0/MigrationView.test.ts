/**
 * App layer (mounted): the migration wizard, pages 1–11 (wizard spec 7). The whole app over the fake ChurchTools and the
 * fake backend (`settings-harness.ts`), started on an old CtPassStore installation: what a page writes is really stored
 * there, rights are really checked.
 */
import type { VueWrapper } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SetupBody, SetupDone } from '@/backend/api';
import { CtHttpError, CtForbiddenError, type Permissions } from 'ct-utils';
import { keyFingerprint, parsePublicKey } from '@/admin/machine-clients';
import { DEMO_OLD_PUBLIC_KEY } from './dev/demo';
import {
    ACCESS_ID,
    answer,
    button,
    cleanup,
    click,
    dialog,
    ENCRYPTION_ID,
    ME,
    settle,
    SETTINGS_ID,
    SETTINGS_VALUE_ID,
    SETUP_COMPLETED_ID,
    start,
    STORE_ID,
    type HarnessOptions,
} from '@/views/settings/settings-harness';
import { expectNoSecretLeak, spyStorage } from '@/views/settings/storage-spy';

const generated = vi.hoisted(() => ({ count: 0 }));
vi.mock('@/setup/provision/password', () => ({
    generateServicePassword: vi.fn(() => `GeneratedServicePassword${++generated.count}xY`),
}));
const PASSWORD_1 = 'GeneratedServicePassword1xY';

vi.mock('@/crypto/keypair', async (original) => ({
    ...(await original<typeof import('@/crypto/keypair')>()),
    generateKeyPair: vi.fn(async () => ({ publicKeyPem: 'PUBLIC', encryptedPrivateKeyPem: 'PRIVATE', password: 'KEYPASSWORD' })),
}));

const BACKEND_URL = 'https://pw.example';
const BERT = 3;
const RADIUS = 4;
const OLD_API = 6;
const GONE = 99;

const key = (byte: number) => btoa(String.fromCharCode(...new Array<number>(32).fill(byte)));
const RADIUS_CLIENT = { id: 'ct-radius', name: 'ct-radius', publicKeys: [key(1)], permissions: ['entries:read'], createdAt: '2026-01-02' };
const BROKEN_CLIENT = { id: 'broken', name: 'broken', publicKeys: ['short'], permissions: ['entries:read'], createdAt: '2026-01-02' };
const OLD_SETTINGS = {
    requirePasswordForPasswordChange: false,
    allowCustomPassword: true,
    adminUsers: [ME, BERT, GONE],
    readAccessUsers: [RADIUS],
    passwordLength: 8,
    backendUrl: BACKEND_URL,
    machineClients: [RADIUS_CLIENT, BROKEN_CLIENT],
};
const ENTRY = { personId: 5, secondaryPwd: 'AAAA' };

/** The operator of an old installation: sees the old categories and reads `settings`, nothing else yet. */
const OLD_PERMISSIONS: Permissions = {
    view: true,
    'create custom category': true,
    'view custom category': [SETTINGS_ID, ENCRYPTION_ID, STORE_ID, SETUP_COMPLETED_ID],
    'edit custom category': [],
    'delete custom category': [],
    'view custom data': [SETTINGS_ID],
    'create custom data': [],
    'edit custom data': [],
    'delete custom data': [],
};

const OLD: HarnessOptions = {
    path: '/',
    operator: true,
    settings: OLD_SETTINGS,
    access: null,
    categories: ['settings', 'encryptionSettings', 'passwordStore', 'setupCompleted'],
    // A real RSA-4096 key: the backup of step 2 must pass the restore's own check.
    publicKey: DEMO_OLD_PUBLIC_KEY,
    values: [
        { categoryId: STORE_ID, value: ENTRY },
        { categoryId: SETUP_COMPLETED_ID, value: { setupCompleted: true } },
    ],
    persons: [
        { id: BERT, firstName: 'Bert', lastName: 'Beispiel' },
        { id: RADIUS, firstName: 'Rita', lastName: 'Radius', statusId: 1 },
        { id: OLD_API, firstName: 'Alter', lastName: 'Apinutzer', cmsUserId: 'ctpassstore' },
    ],
    permissions: OLD_PERMISSIONS,
    backendUnconfigured: true,
    setupLogin: { serviceLogin: 'ctpassstore-api', servicePassword: PASSWORD_1 },
    popupLogin: true,
};

const TEXT = {
    title: 'Datenumstellung',
    waiting: 'Die Erweiterung wird gerade eingerichtet. Wende dich bei Fragen an die Verantwortlichen in deiner Gemeinde.',
    createBackup: 'Sicherung erstellen und herunterladen',
    backupConfirm: 'Ich habe die Sicherung heruntergeladen und sicher abgelegt.',
    next: 'Weiter',
    check: 'Backend prüfen',
    guide: 'Lösche zuerst alle Dateien des alten Backends auf dem Server (per SFTP oder FTPS), auch config/credentials.php. Lade dann die neue Version hoch und mach hier gleich weiter.',
    ctRadius: 'ct-radius funktioniert ab jetzt nicht mehr, bis es aktualisiert und als Maschinen-Client eingetragen ist: Plane einen kurzen WLAN-Ausfall ein und führe die Datenumstellung direkt nach dem Hochladen durch.',
    prepareCategories: 'Kategorien vorbereiten',
    keyLost: 'Ohne den Schlüssel sind die gespeicherten Passwörter nicht nutzbar. Stelle die Sicherung wieder her.',
    groupsSubmit: 'Gruppen einrichten',
    moveClients: 'Maschinen-Clients übernehmen',
    removeRights: 'Ausgewählte Rechte entfernen',
    skipRights: 'Überspringen',
    serviceSubmit: 'Dienstnutzer einrichten',
    oauthCreate: 'OAuth-Client anlegen',
    connect: 'Backend verbinden',
    bindingLogin: 'Anmelden und prüfen',
    finish: 'Datenumstellung abschließen',
    toOldUser: 'Weiter zum alten API-Nutzer',
    deletePerson: 'Person löschen',
    skipOldUser: 'Überspringen',
};

const EN = {
    guide: 'First delete all files of the old backend on the server (by SFTP or FTPS), including config/credentials.php. Then upload the new version and continue here right away.',
    ctRadius: 'From now on ct-radius stops working until it is updated and registered as a machine client: plan a short WiFi outage and run the migration right after the upload.',
};

afterEach(cleanup);

let blobs: Blob[];
beforeEach(() => {
    generated.count = 0;
    blobs = [];
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn((b: Blob) => (blobs.push(b), 'blob:x/1')) });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
});

type Harness = Awaited<ReturnType<typeof start>>;

const heading = (w: VueWrapper) => w.find('.cps-setup__step').text();
const main = (w: VueWrapper) => w.find('main').text();

/** The connect step after the `201`: confirms that the web-cron token is saved (or not needed) and goes on. */
async function confirmCron(w: VueWrapper): Promise<void> {
    await w.find<HTMLInputElement>('.cps-setup__cron-confirm input[type="checkbox"]').setValue(true);
    await settle();
    await click(w, TEXT.next);
}

async function authId(h: Harness, right: string): Promise<number> {
    const id = (await h.fakeCt.permissionDefinitions()).get(right);
    if (id === undefined) throw new Error(`No right ${right}`);
    return id;
}

/** What the old installation granted by hand: the old API user may write the secrets, all members of status 1 may view. */
async function seedOldRights(h: Harness): Promise<void> {
    await h.fakeCt.applyPermissions([
        { domainType: 'person', domainId: OLD_API, operation: 'save', authId: await authId(h, 'ctpassstore:edit custom data'), dataId: [ENCRYPTION_ID, STORE_ID] },
        { domainType: 'person', domainId: OLD_API, operation: 'save', authId: await authId(h, 'ctpassstore:view custom data'), dataId: [SETTINGS_ID] },
        { domainType: 'status', domainId: 1, operation: 'save', authId: await authId(h, 'ctpassstore:view') },
    ]);
}

async function passBackup(w: VueWrapper): Promise<void> {
    await click(w, TEXT.createBackup);
    await w.find<HTMLInputElement>('.cps-migration__backup-confirm input[type="checkbox"]').setValue(true);
    await settle();
    await click(w, TEXT.next);
}

async function passBackend(w: VueWrapper): Promise<void> {
    await passBackup(w);
    await click(w, TEXT.check);
}

async function passCategories(w: VueWrapper): Promise<void> {
    await passBackend(w);
    await click(w, TEXT.prepareCategories);
}

async function passGroups(w: VueWrapper): Promise<void> {
    await passCategories(w);
    await click(w, TEXT.groupsSubmit);
}

async function passClients(w: VueWrapper): Promise<void> {
    await passGroups(w);
    await click(w, TEXT.moveClients);
}

/** Page 7 as it is: nothing listed, „Weiter“; otherwise the preselection is removed after confirming. */
async function passRightsPage(w: VueWrapper): Promise<void> {
    expect(heading(w)).toBe('Schritt 7 von 11: Rechte aufräumen');
    if (button(w, TEXT.next)) return click(w, TEXT.next);
    await click(w, TEXT.removeRights);
    await answer('Entfernen');
}

async function passRights(w: VueWrapper): Promise<void> {
    await passClients(w);
    await passRightsPage(w);
}

async function passServiceUser(w: VueWrapper): Promise<void> {
    await w.find<HTMLSelectElement>('#cps-setup-service-status').setValue('1');
    await settle();
    await click(w, TEXT.serviceSubmit);
}

async function passConnect(w: VueWrapper): Promise<void> {
    await passRights(w);
    await passServiceUser(w);
    await click(w, TEXT.oauthCreate);
    await click(w, TEXT.connect);
    await confirmCron(w);
}

async function passBinding(w: VueWrapper): Promise<void> {
    await passConnect(w);
    await click(w, TEXT.bindingLogin);
}

async function passDone(w: VueWrapper): Promise<void> {
    await passBinding(w);
    await click(w, TEXT.finish);
    await click(w, TEXT.toOldUser);
}

function recordSetup(h: Harness): { bodies: SetupBody[]; answers: SetupDone[] } {
    const record = { bodies: [] as SetupBody[], answers: [] as SetupDone[] };
    const real = h.fakeBackend.postSetup;
    vi.spyOn(h.fakeBackend, 'postSetup').mockImplementation(async (body) => {
        record.bodies.push({ ...body });
        const done = await real(body);
        record.answers.push(done);
        return done;
    });
    return record;
}

const categoryNames = async (h: Harness) => (await h.fakeCt.categories(7)).map((c) => c.name).sort();
const settingsValues = async (h: Harness) => (await h.fakeCt.values(7, SETTINGS_ID)).map((v) => ({ id: v.id, value: JSON.parse(v.value) as Record<string, unknown> }));
async function accessValue(h: Harness): Promise<{ groups: Record<string, { groupId: number }>; machineClients: { id: string }[]; serviceUser?: { personId: number } }> {
    const id = (await h.fakeCt.categories(7)).find((c) => c.name === 'access')!.id;
    const values = await h.fakeCt.values(7, id);
    expect(values).toHaveLength(1);
    return JSON.parse(values[0]!.value) as never;
}

/** Types into the old-user search, waits for the debounce and picks the option. */
async function pickPerson(w: VueWrapper, query: string, name: string): Promise<void> {
    await w.find('.cps-migration__old-user input[role="combobox"]').setValue(query);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await settle();
    const option = w.find('.cps-migration__old-user').findAll('[role="option"]').find((o) => o.find('.ceu-picker__name').text() === name);
    if (!option) throw new Error(`No option „${name}“ in ${w.find('.cps-migration__old-user').text()}`);
    await option.trigger('click');
    await settle();
}

describe('the migration wizard: entry', () => {
    it('opens for the operator in outdated-installation and asks for the backup first', async () => {
        const h = await start(OLD);
        expect(main(h.wrapper)).toContain(TEXT.title);
        expect(heading(h.wrapper)).toBe('Schritt 2 von 11: Sicherung');
        expect(main(h.wrapper)).not.toContain(TEXT.waiting);
    });

    it('everyone else sees the waiting text', async () => {
        const h = await start({ ...OLD, operator: false, permissions: { ...OLD_PERMISSIONS, 'create custom category': false } });
        expect(main(h.wrapper)).toContain(TEXT.waiting);
        expect(h.wrapper.find('.cps-migration').exists()).toBe(false);
    });

    it('an old settings value that can’t be converted stops with a clear text before any write', async () => {
        const h = await start({ ...OLD, settings: { ...OLD_SETTINGS, passwordLength: 4 } });
        const grants = vi.spyOn(h.ct, 'applyPermissions');
        expect(main(h.wrapper)).toContain('Die alten Einstellungen (settings) können nicht umgestellt werden: Die Passwortlänge ist kleiner als 8.');
        expect(button(h.wrapper, TEXT.createBackup)).toBeUndefined();
        expect(h.writes).toEqual([]);
        expect(grants).not.toHaveBeenCalled();
        // The same way back as for settings changed outside the migration.
        expect(h.wrapper.find('.cps-migration a[href="/settings/backup"]').exists()).toBe(true);
    });
});

describe('an old settings value with an extra `schema` key', () => {
    const PLANTED = { ...OLD_SETTINGS, schema: 2 };

    it('still counts as the old layout: the backup is asked first, and step 9 converts it in place', async () => {
        const h = await start({ ...OLD, settings: PLANTED });
        expect(heading(h.wrapper)).toBe('Schritt 2 von 11: Sicherung');
        await passRights(h.wrapper);
        await passServiceUser(h.wrapper);
        await click(h.wrapper, TEXT.oauthCreate);
        await click(h.wrapper, TEXT.connect);
        const [value] = await settingsValues(h);
        expect(value!.id).toBe(SETTINGS_VALUE_ID);
        expect(value!.value).toMatchObject({ schema: 2, passwordLength: 12, requirePasswordForPasswordChange: false, allowCustomPassword: true });
        for (const old of ['adminUsers', 'readAccessUsers', 'machineClients', 'backendUrl']) expect(value!.value).not.toHaveProperty(old);
    });
});

describe('a layout-2 settings value planted while setupCompleted exists', () => {
    const EVIL = 'https://evil.example';
    const PLANTED_V2 = { schema: 2, revision: 1, requirePasswordForPasswordChange: true, allowCustomPassword: false, passwordLength: 12, oauthClientId: 'x' };
    const TAMPERED = 'Die Einstellungen (settings) wurden außerhalb der Datenumstellung geändert';

    it.each([
        ['without backendUrl', PLANTED_V2],
        ['with backendUrl', { ...PLANTED_V2, backendUrl: EVIL }],
    ])('%s and without the groups, the service user and the client of this wizard: stops before the backup, points to the restore, writes nothing', async (_, settings) => {
        const h = await start({ ...OLD, settings });
        const grants = vi.spyOn(h.ct, 'applyPermissions');
        expect(main(h.wrapper)).toContain(TAMPERED);
        expect(main(h.wrapper)).toContain('Stelle die Sicherung der alten Installation wieder her');
        expect(h.wrapper.find('.cps-migration a[href="/settings/backup"]').exists()).toBe(true);
        for (const label of [TEXT.createBackup, TEXT.next, TEXT.finish, TEXT.check]) expect(button(h.wrapper, label)).toBeUndefined();
        expect(h.writes).toEqual([]);
        expect(grants).not.toHaveBeenCalled();
        expect(await categoryNames(h)).toContain('setupCompleted');
    });

    it('in English too', async () => {
        const h = await start({ ...OLD, settings: PLANTED_V2, language: 'en' });
        expect(main(h.wrapper)).toContain('The settings were changed outside the migration');
    });

    it('access that exists but can’t be read yet (rights not effective) is a retry, not the tampered stop', async () => {
        // Step 4 let the operator see every category; O1 on access isn't effective yet.
        const seen = [...OLD_PERMISSIONS['view custom category'], ACCESS_ID];
        const h = await start({ ...OLD, settings: PLANTED_V2, categories: [...OLD.categories!, 'access'], permissions: { ...OLD_PERMISSIONS, 'view custom category': seen } });
        const grants = vi.spyOn(h.ct, 'applyPermissions');
        expect(main(h.wrapper)).not.toContain(TAMPERED);
        expect(main(h.wrapper)).toContain('ChurchTools hat dir das Lesen der Einstellungen oder des Zugriffs (access) noch nicht freigegeben.');
        for (const label of [TEXT.createBackup, TEXT.next, TEXT.finish, TEXT.check]) expect(button(h.wrapper, label)).toBeUndefined();
        expect(button(h.wrapper, 'Erneut versuchen')).toBeDefined();
        expect(h.writes).toEqual([]);
        expect(grants).not.toHaveBeenCalled();
        // Once the operator's rights on access are effective, the read decides: here access is empty, so it is the stop.
        const all = [SETTINGS_ID, ACCESS_ID, ENCRYPTION_ID, STORE_ID, SETUP_COMPLETED_ID];
        h.fakeCt.setPermissions({ ...OLD_PERMISSIONS, 'view custom category': all, 'edit custom category': all, 'view custom data': all, 'create custom data': all, 'edit custom data': all, 'delete custom data': all });
        await click(h.wrapper, 'Erneut versuchen');
        expect(main(h.wrapper)).toContain(TAMPERED);
    });

    describe('r1: the unreadable stop offers more than retrying forever', () => {
        const GRANT = 'Rechte auf die Kategorien erteilen';
        const UNREADABLE = 'ChurchTools hat dir das Lesen der Einstellungen oder des Zugriffs (access) noch nicht freigegeben.';
        const ALL = [SETTINGS_ID, ACCESS_ID, ENCRYPTION_ID, STORE_ID, SETUP_COMPLETED_ID];

        /** ME ran the migration up to step 9; then BERT, a second operator without O1, opens it. */
        async function secondOperatorAfterStep9() {
            const h = await start({ ...OLD, superAdmins: [BERT] });
            await passRights(h.wrapper);
            await passServiceUser(h.wrapper);
            await click(h.wrapper, TEXT.oauthCreate);
            h.fakeBackend.breakNext('unreachable');
            await click(h.wrapper, TEXT.connect);
            expect((await settingsValues(h))[0]!.value.schema).toBe(2);
            h.fakeCt.setCurrentPerson(BERT);
            h.fakeCt.setPermissions({ ...OLD_PERMISSIONS, 'view custom category': ALL, 'view custom data': [] });
            const w = await h.remount();
            expect(main(w)).toContain(UNREADABLE);
            return { h, w };
        }

        it('grants the operator’s own rights on the categories (add-only), then resumes', async () => {
            const { h, w } = await secondOperatorAfterStep9();
            // The way back too, as for settings changed outside the migration.
            expect(w.find('.cps-migration a[href="/settings/backup"]').exists()).toBe(true);
            const mine = await h.fakeCt.domainPermissions('person', ME);
            const grants = vi.spyOn(h.ct, 'applyPermissions');
            await click(w, GRANT);
            expect(main(w)).not.toContain(UNREADABLE);
            // settings are layout 2: no backup, the wizard goes on with the backend.
            expect(heading(w)).toBe('Schritt 3 von 11: Backend');
            // Only saves, only to the current operator.
            const changes = grants.mock.calls.flatMap(([c]) => c);
            expect(changes.length).toBeGreaterThan(0);
            expect(changes.every((c) => c.operation === 'save' && c.domainType === 'person' && c.domainId === BERT)).toBe(true);
            expect(await h.fakeCt.domainPermissions('person', ME)).toEqual(mine);
        });

        it.each([
            ['forbidden', () => new CtForbiddenError(), 'ChurchTools hat den Schritt abgelehnt: Dir fehlt dafür ein Recht.'],
            ['any other error', () => new Error('boom'), 'Das hat nicht geklappt: ChurchTools oder das Backend hat nicht wie erwartet geantwortet.'],
        ])('a failing grant (%s) shows its error and stays, never a silent loop', async (_, error, text) => {
            const { h, w } = await secondOperatorAfterStep9();
            vi.spyOn(h.ct, 'applyPermissions').mockRejectedValueOnce(error());
            await click(w, GRANT);
            expect(main(w)).toContain(text);
            expect(main(w)).toContain(UNREADABLE);
            expect(button(w, GRANT)).toBeDefined();
        });
    });

    it('with what the wizard wrote before step 9 but a backendUrl this session never checked: rights again, then the done page shows the host and deletes the marker only after the confirmation', async () => {
        const h = await start(OLD);
        await passConnect(h.wrapper);
        // Someone with write rights on settings plants an address after step 9; the operator reloads.
        const [stored] = await h.fakeCt.values(7, SETTINGS_ID);
        const value = JSON.parse(stored!.value) as Record<string, unknown>;
        await h.fakeCt.updateValue(7, SETTINGS_ID, stored!.id, JSON.stringify({ ...value, backendUrl: EVIL, revision: (value.revision as number) + 1 }));
        const w = await h.remount();
        await passRightsPage(w);
        expect(heading(w)).toBe('Schritt 10 von 11: Fertig');
        expect(main(w)).toContain('Die Backend-Adresse ist schon gespeichert, wurde aber nicht in dieser Sitzung geprüft.');
        expect(w.find('.cps-migration__stored-host').text()).toBe('evil.example');

        const remove = vi.spyOn(h.ct, 'deleteCategory');
        await click(w, TEXT.finish);
        expect(dialog()?.textContent).toContain(EVIL);
        await answer('Abbrechen');
        expect(remove).not.toHaveBeenCalled();
        expect(await categoryNames(h)).toContain('setupCompleted');
        expect(main(w)).toContain('Abgebrochen: Die Markierung „setupCompleted“ bleibt, es wurde nichts gelöscht.');
        expect(main(w)).not.toContain('Die Datenumstellung ist abgeschlossen.');

        await click(w, TEXT.finish);
        await answer('Adresse ändern');
        expect(remove).toHaveBeenCalledOnce();
        expect(await categoryNames(h)).not.toContain('setupCompleted');
    });

    it('a value planted while this tab runs stops at the next reading of ChurchTools, even with the backup taken', async () => {
        const h = await start(OLD);
        await passBackend(h.wrapper);
        // Someone else with a hand-granted write right on settings.
        const planter = h.fakeCt.as(GONE, { ...OLD_PERMISSIONS, 'edit custom data': [SETTINGS_ID] });
        await planter.updateValue(7, SETTINGS_ID, SETTINGS_VALUE_ID, JSON.stringify({ ...PLANTED_V2, backendUrl: EVIL }));
        await click(h.wrapper, TEXT.prepareCategories);
        expect(main(h.wrapper)).toContain(TAMPERED);
        expect(button(h.wrapper, TEXT.groupsSubmit)).toBeUndefined();
        expect(button(h.wrapper, TEXT.finish)).toBeUndefined();
    });
});

describe('the migration backup must be restorable', () => {
    it('a backup the restore would refuse is not offered: the category is named, no download, no checkbox', async () => {
        const h = await start({ ...OLD, publicKey: 'NOT-A-KEY' });
        await click(h.wrapper, TEXT.createBackup);
        expect(main(h.wrapper)).toContain('Die Sicherung wird nicht angeboten: Beim Zurückspielen würde sie abgelehnt, weil die Kategorie „encryptionSettings“ nicht zum Format passt.');
        expect(blobs).toEqual([]);
        expect(h.wrapper.find('.cps-migration__backup-confirm input[type="checkbox"]').attributes('disabled')).toBeDefined();
        expect(button(h.wrapper, TEXT.next)?.attributes('disabled')).toBeDefined();
        expect(main(h.wrapper)).not.toContain('Die Sicherung wurde heruntergeladen.');
    });

    it('in English too', async () => {
        const h = await start({ ...OLD, publicKey: 'NOT-A-KEY', language: 'en' });
        await click(h.wrapper, 'Create and download the backup');
        expect(main(h.wrapper)).toContain('The backup isn’t offered: restoring it would be refused because the category “encryptionSettings” doesn’t match the format.');
        expect(blobs).toEqual([]);
    });

    it('a resume after step 4 (access exists) still gets a restorable old-layout backup', async () => {
        const h = await start(OLD);
        await passCategories(h.wrapper);
        const w = await h.remount();
        await click(w, TEXT.createBackup);
        expect(blobs).toHaveLength(2);
        const file = JSON.parse(await blobs[1]!.text()) as { layout: string; categories: Record<string, unknown[]> };
        expect(file.layout).toBe('old');
        expect(file.categories).not.toHaveProperty('access');
        expect((await h.fakeCt.categories(7)).some((c) => c.id === ACCESS_ID || c.name === 'access')).toBe(true);
    });
});

describe('page 2: backup', () => {
    it('creates the old-layout backup, offers it for download, and continues only after the download and the ticked box', async () => {
        const h = await start(OLD);
        const confirm = () => h.wrapper.find<HTMLInputElement>('.cps-migration__backup-confirm input[type="checkbox"]');
        expect(main(h.wrapper)).toContain(TEXT.backupConfirm);
        expect(button(h.wrapper, TEXT.next)?.attributes('disabled')).toBeDefined();
        expect(confirm().attributes('disabled')).toBeDefined();
        await click(h.wrapper, TEXT.createBackup);
        expect(blobs).toHaveLength(1);
        const file = JSON.parse(await blobs[0]!.text()) as { layout: string; categories: Record<string, unknown[]> };
        expect(file.layout).toBe('old');
        expect(file.categories).toMatchObject({ settings: [OLD_SETTINGS], encryptionSettings: [{ publicKey: DEMO_OLD_PUBLIC_KEY }], passwordStore: [ENTRY], setupCompleted: [{ setupCompleted: true }] });
        // Downloaded, not yet confirmed.
        expect(button(h.wrapper, TEXT.next)?.attributes('disabled')).toBeDefined();
        await confirm().setValue(true);
        await settle();
        expect(button(h.wrapper, TEXT.next)?.attributes('disabled')).toBeUndefined();
        await click(h.wrapper, TEXT.next);
        expect(heading(h.wrapper)).toBe('Schritt 3 von 11: Backend');
        // The backup only read: nothing stored changed.
        expect(h.writes).toEqual([]);
    });

    it('the box alone doesn’t continue without the download', async () => {
        const h = await start(OLD);
        const confirm = h.wrapper.find<HTMLInputElement>('.cps-migration__backup-confirm input[type="checkbox"]');
        confirm.element.disabled = false;
        await confirm.setValue(true);
        await settle();
        expect(button(h.wrapper, TEXT.next)?.attributes('disabled')).toBeDefined();
    });
});

describe('page 3: backend', () => {
    it('prefills the old address and guides through the upload, with the ct-radius note', async () => {
        const h = await start(OLD);
        await passBackup(h.wrapper);
        expect(h.wrapper.find<HTMLInputElement>('#cps-setup-backend-url').element.value).toBe(BACKEND_URL);
        expect(main(h.wrapper)).toContain(TEXT.guide);
        expect(main(h.wrapper)).toContain(TEXT.ctRadius);
        await click(h.wrapper, TEXT.check);
        expect(heading(h.wrapper)).toBe('Schritt 4 von 11: Kategorien');
    });

    it('in English too', async () => {
        const h = await start({ ...OLD, language: 'en' });
        await click(h.wrapper, 'Create and download the backup');
        await h.wrapper.find<HTMLInputElement>('.cps-migration__backup-confirm input[type="checkbox"]').setValue(true);
        expect(main(h.wrapper)).toContain('I downloaded the backup and stored it in a safe place.');
        await settle();
        await click(h.wrapper, 'Next');
        expect(heading(h.wrapper)).toBe('Step 3 of 11: Backend');
        expect(main(h.wrapper)).toContain(EN.guide);
        expect(main(h.wrapper)).toContain(EN.ctRadius);
    });
});

describe('page 4: categories', () => {
    it('creates access, grants O1, keeps the key and the marker', async () => {
        const h = await start(OLD);
        await passBackend(h.wrapper);
        expect(main(h.wrapper)).toContain('Der vorhandene Schlüssel in „encryptionSettings“ bleibt.');
        await click(h.wrapper, TEXT.prepareCategories);
        expect(heading(h.wrapper)).toBe('Schritt 5 von 11: Gruppen');
        expect(await categoryNames(h)).toEqual(['access', 'encryptionSettings', 'passwordStore', 'settings', 'setupCompleted']);
        expect((await h.fakeCt.values(7, ENCRYPTION_ID)).map((v) => v.value)).toEqual([JSON.stringify({ publicKey: DEMO_OLD_PUBLIC_KEY })]);
        expect((await h.fakeCt.values(7, SETUP_COMPLETED_ID)).map((v) => v.value)).toEqual([JSON.stringify({ setupCompleted: true })]);
    });

    it('an old installation without setupCompleted gets the marker', async () => {
        const h = await start({ ...OLD, categories: ['settings', 'encryptionSettings', 'passwordStore'], values: [{ categoryId: STORE_ID, value: ENTRY }], permissions: { ...OLD_PERMISSIONS, 'view custom category': [SETTINGS_ID, ENCRYPTION_ID, STORE_ID] } });
        expect(heading(h.wrapper)).toBe('Schritt 2 von 11: Sicherung');
        await passCategories(h.wrapper);
        expect(heading(h.wrapper)).toBe('Schritt 5 von 11: Gruppen');
        const marker = (await h.fakeCt.categories(7)).find((c) => c.name === 'setupCompleted')!;
        expect((await h.fakeCt.values(7, marker.id)).map((v) => JSON.parse(v.value) as unknown)).toEqual([{ setupCompleted: true }]);
    });

    it('a missing key while passwordStore has entries stops with the spec’s text', async () => {
        const h = await start({ ...OLD, publicKey: undefined });
        await passBackup(h.wrapper);
        expect(main(h.wrapper)).toContain(TEXT.keyLost);
        expect(button(h.wrapper, TEXT.check)).toBeUndefined();
        expect(button(h.wrapper, TEXT.prepareCategories)).toBeUndefined();
        expect(h.writes).toEqual([]);
    });
});

describe('page 5: groups', () => {
    it('prefills the admins with the old admins who still exist and lists the missing ones', async () => {
        const h = await start(OLD);
        await passCategories(h.wrapper);
        const admins = h.wrapper.find('.cps-setup__group--admins').text();
        expect(admins).toContain('Bert Beispiel');
        expect(main(h.wrapper)).toContain(`Diese Admins der alten Installation gibt es in ChurchTools nicht mehr; sie werden nicht übernommen: ${GONE}`);
        await click(h.wrapper, TEXT.groupsSubmit);
        expect(heading(h.wrapper)).toBe('Schritt 6 von 11: Maschinen-Clients');
        const access = await accessValue(h);
        expect((await h.fakeCt.groupMembers(access.groups.admins!.groupId)).map((m) => m.id).sort()).toEqual([ME, BERT]);
    });
});

describe('page 6: machine clients', () => {
    it('moves the valid clients, lists the dropped ones with the reason and notes ct-radius', async () => {
        const h = await start(OLD);
        await passGroups(h.wrapper);
        const page = main(h.wrapper);
        expect(page).toContain('ct-radius');
        expect(page).toContain('broken');
        expect(page).toContain('ungültig');
        expect(page).toContain('Die alte Liste „readAccessUsers“ entfällt.');
        await click(h.wrapper, TEXT.moveClients);
        expect(heading(h.wrapper)).toBe('Schritt 7 von 11: Rechte aufräumen');
        expect((await accessValue(h)).machineClients.map((c) => c.id)).toEqual(['ct-radius']);
    });

    it('lists each moved client with its name, permission and key fingerprints, as the restore does (r3)', async () => {
        const wlan = { id: 'wlan', name: 'WLAN-Server <b>', publicKeys: [key(2), key(3)], permissions: [], createdAt: '2026-01-02' };
        const h = await start({ ...OLD, settings: { ...OLD_SETTINGS, machineClients: [RADIUS_CLIENT, wlan] } });
        await passGroups(h.wrapper);
        const items = h.wrapper.findAll('.cps-migration__clients li');
        const fp = (k: string) => keyFingerprint(parsePublicKey(k)!);
        const radius = items.find((li) => li.text().includes('ct-radius'))!;
        expect(radius.text()).toContain('darf lesen');
        expect(radius.text()).toContain(`Schlüssel: ${fp(key(1))}`);
        const other = items.find((li) => li.text().includes('wlan'))!;
        // The name is stored data: plain text, isolated.
        expect(other.find('bdi').text()).toBe('WLAN-Server <b>');
        expect(other.find('b').exists()).toBe(false);
        expect(other.text()).toContain('darf nichts');
        expect(other.findAll('code').map((c) => c.text())).toEqual([fp(key(2)), fp(key(3))]);
    });

    it('a reload on this page never adds a client twice', async () => {
        const h = await start(OLD);
        await passGroups(h.wrapper);
        // Another tab moved the client already.
        const accessId = (await h.fakeCt.categories(7)).find((c) => c.name === 'access')!.id;
        const [value] = await h.fakeCt.values(7, accessId);
        const stored = JSON.parse(value!.value) as Record<string, unknown>;
        await h.fakeCt.updateValue(7, accessId, value!.id, JSON.stringify({ ...stored, machineClients: [RADIUS_CLIENT], revision: (stored.revision as number) + 1 }));
        await click(h.wrapper, TEXT.moveClients);
        expect((await accessValue(h)).machineClients.map((c) => c.id)).toEqual(['ct-radius']);
    });
});

describe('page 7: rights cleanup', () => {
    it('preselects write rights and rights on the secrets, lists view rights unselected, removes with one bulk after confirming', async () => {
        const h = await start(OLD);
        await seedOldRights(h);
        await passClients(h.wrapper);
        // The new service user doesn't exist yet at step 7, so the intro doesn't talk about its rights.
        expect(main(h.wrapper)).toContain('Deine Rechte und die der beiden Gruppen bleiben und stehen nicht hier.');
        expect(main(h.wrapper)).not.toContain('neuen Dienstnutzers');
        const rows = h.wrapper.findAll('.cps-migration__right');
        const row = (domain: string, right: string) => rows.find((r) => r.text().includes(domain) && r.text().includes(right));
        const checked = (domain: string, right: string, category: string) =>
            rows.filter((r) => r.text().includes(domain) && r.text().includes(right) && r.text().includes(category)).map((r) => r.find<HTMLInputElement>('input[type="checkbox"]').element.checked);
        // The fake lets the operator read persons only through groups: the old API user is labelled by its ID.
        expect(checked(`#${OLD_API}`, 'edit custom data', 'passwordStore')).toEqual([true]);
        expect(checked(`#${OLD_API}`, 'edit custom data', 'encryptionSettings')).toEqual([true]);
        expect(checked(`#${OLD_API}`, 'view custom data', 'settings')).toEqual([false]);
        expect(row('Status Freund', 'ctpassstore:view')!.find<HTMLInputElement>('input[type="checkbox"]').element.checked).toBe(false);
        // The operator's own rights on the marker (granted by the backup and step 4, gone with it in step 10) aren't listed.
        expect(rows.filter((r) => r.text().includes('Anna Admin'))).toEqual([]);

        const bulk = vi.spyOn(h.ct, 'applyPermissions');
        await click(h.wrapper, TEXT.removeRights);
        expect(dialog()?.textContent).toContain('2');
        await answer('Entfernen');
        expect(bulk).toHaveBeenCalledOnce();
        expect(heading(h.wrapper)).toBe('Schritt 8 von 11: Dienstnutzer');
        const left = await h.fakeCt.domainPermissions('person', OLD_API);
        expect(left).toEqual([{ authId: await authId(h, 'ctpassstore:view custom data'), dataId: [SETTINGS_ID] }]);
        expect(await h.fakeCt.domainPermissions('status', 1)).toEqual([
            { authId: await authId(h, 'ctpassstore:view'), dataId: null },
            { authId: await authId(h, 'churchdb:security level view own data'), dataId: [1] },
        ]);
    });

    it('removed rights that don’t go away keep their error visible after the listing is read again', async () => {
        const h = await start(OLD);
        await seedOldRights(h);
        await passClients(h.wrapper);
        // ChurchTools answers 204, but the read-back keeps showing the old rights.
        const real = h.ct.domainPermissions.bind(h.ct);
        const seen = new Map<string, Awaited<ReturnType<typeof real>>>();
        vi.spyOn(h.ct, 'domainPermissions').mockImplementation(async (type, id) => {
            const key = `${type}:${id}`;
            if (!seen.has(key)) seen.set(key, await real(type, id));
            return seen.get(key)!;
        });
        await click(h.wrapper, TEXT.removeRights);
        vi.useFakeTimers({ toFake: ['setTimeout'] });
        try {
            [...(dialog()?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find((b) => b.textContent?.trim() === 'Entfernen')!.click();
            for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(1000);
        } finally {
            vi.useRealTimers();
        }
        await settle();
        expect(heading(h.wrapper)).toBe('Schritt 7 von 11: Rechte aufräumen');
        expect(h.wrapper.find('main .ceu-banner--error').text()).toContain('wurden nicht entfernt. Versuch es noch einmal.');
    });

    it('cancelling the dialog removes nothing; there is no skip; confirming with nothing selected continues without a bulk', async () => {
        const h = await start(OLD);
        await seedOldRights(h);
        await passClients(h.wrapper);
        const bulk = vi.spyOn(h.ct, 'applyPermissions');
        await click(h.wrapper, TEXT.removeRights);
        await answer('Abbrechen');
        expect(bulk).not.toHaveBeenCalled();
        expect(heading(h.wrapper)).toBe('Schritt 7 von 11: Rechte aufräumen');
        expect(button(h.wrapper, TEXT.skipRights)).toBeUndefined();
        for (const box of h.wrapper.findAll<HTMLInputElement>('.cps-migration__right input[type="checkbox"]')) await box.setValue(false);
        await settle();
        await click(h.wrapper, TEXT.removeRights);
        expect(bulk).not.toHaveBeenCalled();
        expect(heading(h.wrapper)).toBe('Schritt 8 von 11: Dienstnutzer');
        expect((await h.fakeCt.domainPermissions('person', OLD_API)).length).toBeGreaterThan(0);
    });

    it('a load error other than 403 offers a retry, never a skip', async () => {
        const h = await start(OLD);
        await seedOldRights(h);
        await passGroups(h.wrapper);
        // The groups' read-back lists holders too: the refusal is for the rights page's listing.
        vi.spyOn(h.ct, 'permissionHolders').mockRejectedValueOnce(new Error('network'));
        await click(h.wrapper, TEXT.moveClients);
        expect(main(h.wrapper)).toContain('Das hat nicht geklappt');
        expect(button(h.wrapper, TEXT.skipRights)).toBeUndefined();
        expect(button(h.wrapper, TEXT.next)).toBeUndefined();
        await click(h.wrapper, 'Erneut versuchen');
        expect(h.wrapper.findAll('.cps-migration__right').length).toBeGreaterThan(0);
    });

    it('a refused listing (403) can be skipped; the last page says to remove the old rights by hand', async () => {
        const h = await start(OLD);
        await seedOldRights(h);
        await passGroups(h.wrapper);
        // The groups' read-back lists holders too: the refusal is for the rights page's listing.
        vi.spyOn(h.ct, 'permissionHolders').mockRejectedValueOnce(new CtForbiddenError());
        await click(h.wrapper, TEXT.moveClients);
        expect(main(h.wrapper)).toContain('ChurchTools hat das Auflisten der Rechte abgelehnt.');
        await click(h.wrapper, TEXT.skipRights);
        expect(heading(h.wrapper)).toBe('Schritt 8 von 11: Dienstnutzer');
        await passServiceUser(h.wrapper);
        await click(h.wrapper, TEXT.oauthCreate);
        await click(h.wrapper, TEXT.connect);
        await confirmCron(h.wrapper);
        await click(h.wrapper, TEXT.bindingLogin);
        await click(h.wrapper, TEXT.finish);
        await click(h.wrapper, TEXT.toOldUser);
        await click(h.wrapper, TEXT.skipOldUser);
        expect(main(h.wrapper)).toContain('Die Rechte für CtPassStore aus der alten Installation wurden nicht aufgeräumt.');
    });
});

describe('pages 8–10: service user, OAuth, connect, binding, done', () => {
    it('always creates a new service user, replaces settings in place without backendUrl, then writes backendUrl before deleting setupCompleted', async () => {
        const h = await start(OLD);
        const record = recordSetup(h);
        await passRights(h.wrapper);
        expect(heading(h.wrapper)).toBe('Schritt 8 von 11: Dienstnutzer');
        await passServiceUser(h.wrapper);
        expect(heading(h.wrapper)).toBe('Schritt 8 von 11: OAuth-Client');
        await click(h.wrapper, TEXT.oauthCreate);
        expect(heading(h.wrapper)).toBe('Schritt 9 von 11: Verbinden');
        expect(main(h.wrapper)).toContain('Die Mindestlänge für Passwörter steigt auf 12; gespeicherte Passwörter bleiben gültig.');
        const settingsWrites = () => h.writes.filter((w) => w.categoryId === SETTINGS_ID).length;
        const before = settingsWrites();
        await click(h.wrapper, TEXT.connect);
        // Same value ID, layout 2, the old fields gone, no backendUrl yet; the new client in the same write (a
        // layout-2 value without it while the marker exists would stop a resume as changed outside the migration).
        const values = await settingsValues(h);
        expect(values.map((v) => v.id)).toEqual([SETTINGS_VALUE_ID]);
        expect(values[0]!.value).toEqual({ schema: 2, revision: 1, requirePasswordForPasswordChange: false, allowCustomPassword: true, passwordLength: 12, oauthClientId: record.bodies[0]!.oauthClientId });
        expect(settingsWrites() - before).toBe(1);
        expect(record.bodies[0]!.serviceLogin).toBe('ctpassstore-api');
        await confirmCron(h.wrapper);
        expect(heading(h.wrapper)).toBe('Schritt 9 von 11: Bindungsprüfung');
        await click(h.wrapper, TEXT.bindingLogin);
        expect(heading(h.wrapper)).toBe('Schritt 10 von 11: Fertig');

        const note = () => h.wrapper.find('.cps-setup__created').text();
        expect(note()).toContain('Wenn du die Einrichtung abbrichst, kannst du diese Objekte in ChurchTools von Hand entfernen.');
        const order: string[] = [];
        const update = h.ct.updateValue;
        vi.spyOn(h.ct, 'updateValue').mockImplementation((m, c, id, value) => (order.push(`update ${c}`), update(m, c, id, value)));
        const remove = h.ct.deleteCategory;
        vi.spyOn(h.ct, 'deleteCategory').mockImplementation((m, c) => (order.push(`delete ${c}`), remove(m, c)));
        await click(h.wrapper, TEXT.finish);
        expect(order).toEqual([`update ${SETTINGS_ID}`, `delete ${SETUP_COMPLETED_ID}`]);
        expect((await settingsValues(h))[0]!.value.backendUrl).toBe(BACKEND_URL);
        expect(await categoryNames(h)).not.toContain('setupCompleted');
        expect(main(h.wrapper)).toContain('Die Datenumstellung ist abgeschlossen.');
        // A reload doesn't come back to step 11 (the state is no longer outdated-installation).
        expect(main(h.wrapper)).toContain('Lädst du die Seite vorher neu, kommt dieser Schritt nicht wieder: Lösch den alten API-Nutzer dann von Hand in der Personenverwaltung von ChurchTools.');
        expect(note()).toContain('CtPassStore braucht diese Objekte. Lösch sie nicht.');
        await click(h.wrapper, TEXT.toOldUser);
        expect(heading(h.wrapper)).toBe('Schritt 11 von 11: Alter API-Nutzer');
        expect(note()).toContain('CtPassStore braucht diese Objekte. Lösch sie nicht.');
        expect(note()).not.toContain('von Hand entfernen');
    });

    it('the 201 with the cron token got lost: the last page says so and links to the guide', async () => {
        const h = await start(OLD);
        await passRights(h.wrapper);
        await passServiceUser(h.wrapper);
        await click(h.wrapper, TEXT.oauthCreate);
        h.fakeBackend.breakNext('unreachable', { afterWrite: true });
        await click(h.wrapper, TEXT.connect);
        await click(h.wrapper, 'Erneut versuchen');
        await click(h.wrapper, TEXT.bindingLogin);
        await click(h.wrapper, TEXT.finish);
        expect(h.wrapper.find('.cps-cron-missed a').attributes('href')).toMatch(/\/backend\/docs\/operations\.md#web-cron-no-server-cron$/);
    });

    it('backendUrl was stored but the answer got lost: the retry finishes, with the self-test, and the objects count as in use', async () => {
        const h = await start(OLD);
        await passBinding(h.wrapper);
        const update = h.ct.updateValue;
        vi.spyOn(h.ct, 'updateValue').mockImplementationOnce(async (...args) => {
            await update(...args);
            throw new CtHttpError(504, 'timeout');
        });
        await click(h.wrapper, TEXT.finish);
        expect(await categoryNames(h)).toContain('setupCompleted');
        await click(h.wrapper, TEXT.finish);
        expect(await categoryNames(h)).not.toContain('setupCompleted');
        expect(h.selfTests).toHaveLength(1);
        expect(h.wrapper.find('.cps-setup__created').text()).toContain('CtPassStore braucht diese Objekte. Lösch sie nicht.');
    });

    it('another tab changed the client before the last step: says so, writes no backendUrl and keeps the marker', async () => {
        const h = await start(OLD);
        await passBinding(h.wrapper);
        const [value] = await h.fakeCt.values(7, SETTINGS_ID);
        await h.fakeCt.updateValue(7, SETTINGS_ID, value!.id, JSON.stringify({ ...(JSON.parse(value!.value) as object), oauthClientId: 'other-tab', revision: 2 }));
        await click(h.wrapper, TEXT.finish);
        expect(main(h.wrapper)).toContain('Der gespeicherte Wert „settings“ wurde inzwischen geändert');
        expect((await settingsValues(h))[0]!.value.backendUrl).toBeUndefined();
        expect(await categoryNames(h)).toContain('setupCompleted');
    });

    it('a failed last page names class and status, never the message', async () => {
        const h = await start(OLD);
        await passBinding(h.wrapper);
        vi.spyOn(h.ct, 'deleteCategory').mockRejectedValueOnce(new CtHttpError(500, 'SECRET'));
        await click(h.wrapper, TEXT.finish);
        expect(main(h.wrapper)).toContain('(CtHttpError, HTTP 500)');
        expect(main(h.wrapper)).not.toContain('SECRET');
    });

    it('a failed search for the old user names class and status, never the message', async () => {
        const h = await start(OLD);
        await passBinding(h.wrapper);
        await click(h.wrapper, TEXT.finish);
        await click(h.wrapper, TEXT.toOldUser);
        expect(main(h.wrapper)).not.toContain('CtHttpError');
        vi.spyOn(h.ct, 'searchPersons').mockRejectedValueOnce(new CtHttpError(500, 'SECRET'));
        await h.wrapper.find('.cps-migration__old-user input[role="combobox"]').setValue('Alter');
        await new Promise((resolve) => setTimeout(resolve, 300));
        await settle();
        expect(main(h.wrapper)).toContain('(CtHttpError, HTTP 500)');
        expect(main(h.wrapper)).not.toContain('SECRET');
    });

    it('a failed reading of what exists names class and status', async () => {
        const h = await start(OLD);
        await passBackend(h.wrapper);
        vi.spyOn(h.store, 'readAccess').mockRejectedValueOnce(new CtHttpError(500, 'SECRET'));
        await click(h.wrapper, TEXT.prepareCategories);
        expect(main(h.wrapper)).toContain('(CtHttpError, HTTP 500)');
        expect(main(h.wrapper)).not.toContain('SECRET');
    });

    it('a failed binding check never writes backendUrl nor deletes setupCompleted', async () => {
        const h = await start({ ...OLD, popupLogin: false });
        await passConnect(h.wrapper);
        await click(h.wrapper, TEXT.bindingLogin);
        expect(heading(h.wrapper)).toBe('Schritt 9 von 11: Bindungsprüfung');
        expect((await settingsValues(h))[0]!.value.backendUrl).toBeUndefined();
        expect(await categoryNames(h)).toContain('setupCompleted');
    });
});

describe('duplicate old settings values', () => {
    it('identical ones: step 9 replaces the newest and deletes the others, and the migration goes through step 10', async () => {
        const h = await start({ ...OLD, values: [...OLD.values!, { categoryId: SETTINGS_ID, value: { ...OLD_SETTINGS } }] });
        expect(await settingsValues(h)).toHaveLength(2);
        await passBinding(h.wrapper);
        const values = await settingsValues(h);
        expect(values).toHaveLength(1);
        expect(values[0]!.value).toMatchObject({ schema: 2, passwordLength: 12 });
        expect(heading(h.wrapper)).toBe('Schritt 10 von 11: Fertig');
        await click(h.wrapper, TEXT.finish);
        expect((await settingsValues(h))[0]!.value.backendUrl).toBe(BACKEND_URL);
        expect(await categoryNames(h)).not.toContain('setupCompleted');
        expect(main(h.wrapper)).toContain('Die Datenumstellung ist abgeschlossen.');
    });

    it('a resume after step 9 wrote the value but before the others were deleted continues, never as changed outside', async () => {
        // The backend accepts only the second password: the one made after the reload.
        const h = await start({
            ...OLD,
            values: [...OLD.values!, { categoryId: SETTINGS_ID, value: { ...OLD_SETTINGS } }],
            setupLogin: { serviceLogin: 'ctpassstore-api', servicePassword: 'GeneratedServicePassword2xY' },
        });
        await passRights(h.wrapper);
        await passServiceUser(h.wrapper);
        await click(h.wrapper, TEXT.oauthCreate);
        vi.spyOn(h.ct, 'deleteValue').mockRejectedValueOnce(new Error('network'));
        await click(h.wrapper, TEXT.connect);
        const left = await settingsValues(h);
        expect(left).toHaveLength(2);
        expect(left.filter((v) => v.value.schema === 2)).toHaveLength(1);
        const w = await h.remount();
        expect(main(w)).not.toContain('außerhalb der Datenumstellung geändert');
        expect(heading(w)).toBe('Schritt 3 von 11: Backend');
        await w.find<HTMLInputElement>('#cps-setup-backend-url').setValue(BACKEND_URL);
        await settle();
        await click(w, TEXT.check);
        await passRightsPage(w);
        await click(w, TEXT.serviceSubmit);
        await click(w, TEXT.oauthCreate);
        await click(w, TEXT.connect);
        const values = await settingsValues(h);
        expect(values).toHaveLength(1);
        expect(values[0]!.value.schema).toBe(2);
    });

    it('differing ones stop with a clear text before any write', async () => {
        const h = await start({ ...OLD, values: [...OLD.values!, { categoryId: SETTINGS_ID, value: { ...OLD_SETTINGS, passwordLength: 10 } }] });
        const grants = vi.spyOn(h.ct, 'applyPermissions');
        expect(main(h.wrapper)).toContain('Die alten Einstellungen (settings) sind mehrfach gespeichert, mit unterschiedlichem Inhalt.');
        expect(button(h.wrapper, TEXT.createBackup)).toBeUndefined();
        expect(h.writes).toEqual([]);
        expect(grants).not.toHaveBeenCalled();
    });
});

describe('the wizard’s login (wizard spec 6 item 2, 7)', () => {
    it('once step 10 wrote settings, leaving the wizard keeps the login (it is the app’s now), even if the marker delete failed', async () => {
        const h = await start(OLD);
        await passBinding(h.wrapper);
        vi.spyOn(h.ct, 'deleteCategory').mockRejectedValueOnce(new Error('network'));
        await click(h.wrapper, TEXT.finish);
        expect((await settingsValues(h))[0]!.value.backendUrl).toBe(BACKEND_URL);
        expect(h.auth.info()).not.toBeNull();
        // `settings` name the new backend already, so the objects are in use although the step failed.
        expect(h.wrapper.find('.cps-setup__created').text()).toContain('CtPassStore braucht diese Objekte. Lösch sie nicht.');
        await h.router.push('/settings/backup');
        await settle();
        expect(h.wrapper.find('.cps-migration').exists()).toBe(false);
        expect(h.auth.info()).not.toBeNull();
    });

    it('leaving before step 10 gives the app its own (none) login configuration back', async () => {
        const h = await start(OLD);
        await passBinding(h.wrapper);
        expect(h.auth.info()).not.toBeNull();
        await h.router.push('/settings/backup');
        await settle();
        expect(h.auth.info()).toBeNull();
    });
});

describe('page 11: the old API user', () => {
    it('shows the person, refuses the operator, the service user and group members, and deletes only with the typed last name', async () => {
        const h = await start(OLD);
        await passDone(h.wrapper);
        const remove = vi.spyOn(h.ct, 'deletePerson');
        // A5: the admin group (the operator is in it) may see the users group; the fake doesn't derive that from the grant.
        h.fakeCt.setViewGroups([(await accessValue(h)).groups.users!.groupId]);

        await pickPerson(h.wrapper, 'Anna', 'Anna Admin');
        expect(main(h.wrapper)).toContain('Das bist du selbst');
        expect(button(h.wrapper, TEXT.deletePerson)).toBeUndefined();
        await pickPerson(h.wrapper, 'Bert', 'Bert Beispiel');
        expect(main(h.wrapper)).toContain('Mitglied der Nutzer- oder Admin-Gruppe');
        expect(button(h.wrapper, TEXT.deletePerson)).toBeUndefined();
        await pickPerson(h.wrapper, 'CtPassStore', 'CtPassStore API');
        expect(main(h.wrapper)).toContain('Das ist der neue Dienstnutzer');
        expect(button(h.wrapper, TEXT.deletePerson)).toBeUndefined();

        await pickPerson(h.wrapper, 'Alter', 'Alter Apinutzer');
        const details = h.wrapper.find('.cps-migration__old-user dl').text();
        for (const part of ['Alter', 'Apinutzer', 'ctpassstore', String(OLD_API)]) expect(details).toContain(part);
        await click(h.wrapper, TEXT.deletePerson);
        const confirm = () => [...dialog()!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Löschen')!;
        const field = dialog()!.querySelector<HTMLInputElement>('input')!;
        field.value = 'Falsch';
        field.dispatchEvent(new Event('input'));
        await settle();
        expect(confirm().disabled).toBe(true);
        field.value = 'Apinutzer';
        field.dispatchEvent(new Event('input'));
        await settle();
        await answer('Löschen');
        expect(remove).toHaveBeenCalledExactlyOnceWith(OLD_API);
        expect(main(h.wrapper)).toContain('Die Datenumstellung ist abgeschlossen.');
    });

    it('members that can’t be read: nobody is deleted', async () => {
        const h = await start(OLD);
        await passDone(h.wrapper);
        await pickPerson(h.wrapper, 'Alter', 'Alter Apinutzer');
        expect(main(h.wrapper)).toContain('Die Mitglieder der Nutzer- und der Admin-Gruppe konnten nicht gelesen werden.');
        expect(button(h.wrapper, TEXT.deletePerson)).toBeUndefined();
    });

    it('skipping leaves the person and hints to remove its rights', async () => {
        const h = await start(OLD);
        await passDone(h.wrapper);
        const remove = vi.spyOn(h.ct, 'deletePerson');
        await click(h.wrapper, TEXT.skipOldUser);
        expect(remove).not.toHaveBeenCalled();
        expect(main(h.wrapper)).toContain('Entferne in ChurchTools die Rechte des alten API-Nutzers');
    });
});

describe('resuming after a reload', () => {
    it('after the categories: the backup is asked again, nothing is created twice', async () => {
        const h = await start(OLD);
        await passCategories(h.wrapper);
        const w = await h.remount();
        expect(heading(w)).toBe('Schritt 2 von 11: Sicherung');
        await passBackend(w);
        expect(heading(w)).toBe('Schritt 5 von 11: Gruppen');
        expect((await categoryNames(h)).filter((n) => n === 'access')).toHaveLength(1);
    });

    it('after the groups: resumes at the machine clients without new groups', async () => {
        const h = await start(OLD);
        await passGroups(h.wrapper);
        const groups = (await accessValue(h)).groups;
        const w = await h.remount();
        await passBackend(w);
        expect(heading(w)).toBe('Schritt 6 von 11: Maschinen-Clients');
        expect((await accessValue(h)).groups).toEqual(groups);
    });

    it('after the machine clients: resumes at the rights cleanup, the client stays once', async () => {
        const h = await start(OLD);
        await passClients(h.wrapper);
        const w = await h.remount();
        await passBackend(w);
        expect(heading(w)).toBe('Schritt 7 von 11: Rechte aufräumen');
        expect((await accessValue(h)).machineClients.map((c) => c.id)).toEqual(['ct-radius']);
    });

    it('after step 9 (settings layout 2, setupCompleted still there): still outdated-installation, no backup, a new password, nothing created twice', async () => {
        const spy = spyStorage();
        try {
            // The backend accepts only the second password: the one made after the reload.
            const h = await start({ ...OLD, setupLogin: { serviceLogin: 'ctpassstore-api', servicePassword: 'GeneratedServicePassword2xY' } });
            const record = recordSetup(h);
            await passRights(h.wrapper);
            await passServiceUser(h.wrapper);
            await click(h.wrapper, TEXT.oauthCreate);
            // Settings are written (layout 2), then the POST never reaches the backend: the operator reloads.
            h.fakeBackend.breakNext('unreachable');
            await click(h.wrapper, TEXT.connect);
            expect((await settingsValues(h))[0]!.value.schema).toBe(2);
            const before = await accessValue(h);
            const w = await h.remount();
            expect(w.find('.cps-migration').exists()).toBe(true);
            // settings are layout 2: the backup was taken before.
            expect(heading(w)).toBe('Schritt 3 von 11: Backend');
            await w.find<HTMLInputElement>('#cps-setup-backend-url').setValue(BACKEND_URL);
            await settle();
            await click(w, TEXT.check);
            // The rights are listed again (only the session marks them done).
            await passRightsPage(w);
            expect(heading(w)).toBe('Schritt 8 von 11: Dienstnutzer');
            await click(w, TEXT.serviceSubmit);
            expect(heading(w)).toBe('Schritt 8 von 11: OAuth-Client');
            const after = await accessValue(h);
            expect(after.groups).toEqual(before.groups);
            expect(after.serviceUser).toEqual(before.serviceUser);
            expect(await categoryNames(h)).toContain('setupCompleted');
            await click(w, TEXT.oauthCreate);
            await click(w, TEXT.connect);
            expect(record.answers).toHaveLength(1);
            expect(record.bodies.at(-1)!.servicePassword).toBe('GeneratedServicePassword2xY');
            expect(heading(w)).toBe('Schritt 9 von 11: Verbinden');
            expect((await settingsValues(h)).map((v) => v.id)).toEqual([SETTINGS_VALUE_ID]);
            expect((await settingsValues(h))[0]!.value.oauthClientId).toBe(record.bodies.at(-1)!.oauthClientId);
            // Both attempts' secrets and passwords, the lost first ones too.
            expectNoSecretLeak(spy, { secrets: record.bodies.flatMap((b) => [b.oauthClientSecret, b.servicePassword]), authStorage: h.authStorage });
        } finally {
            spy.restore();
        }
    });

    it('after backendUrl was written but before setupCompleted was deleted: the done page only deletes it', async () => {
        const h = await start(OLD);
        await passBinding(h.wrapper);
        vi.spyOn(h.ct, 'deleteCategory').mockRejectedValueOnce(new Error('network'));
        await click(h.wrapper, TEXT.finish);
        expect((await settingsValues(h))[0]!.value.backendUrl).toBe(BACKEND_URL);
        expect(await categoryNames(h)).toContain('setupCompleted');
        vi.restoreAllMocks();
        vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
        const w = await h.remount();
        await passRightsPage(w);
        expect(heading(w)).toBe('Schritt 10 von 11: Fertig');
        // No binding check in this session: the stored address's host, and its confirmation before the marker goes.
        expect(main(w)).toContain('pw.example');
        const writes = h.writes.length;
        await click(w, TEXT.finish);
        expect(dialog()?.textContent).toContain(BACKEND_URL);
        await answer('Adresse ändern');
        expect(h.writes.length).toBe(writes);
        expect(await categoryNames(h)).not.toContain('setupCompleted');
        await click(w, TEXT.toOldUser);
        expect(heading(w)).toBe('Schritt 11 von 11: Alter API-Nutzer');
    });
});

/** An old installation migrated through page 11; returns the OAuth secret and the service password the backend got, and the storage `Auth` used. */
async function runToDone(): Promise<{ secret: string; password: string; authStorage: Harness['authStorage'] }> {
    const h = await start(OLD);
    const record = recordSetup(h);
    await passDone(h.wrapper);
    expect(heading(h.wrapper)).toBe('Schritt 11 von 11: Alter API-Nutzer');
    const { oauthClientSecret: secret, servicePassword: password } = record.bodies[0]!;
    expect(secret).toMatch(/^fake-secret-/);
    expect(password).toBe(PASSWORD_1);
    return { secret, password, authStorage: h.authStorage };
}

describe('secrets', () => {
    it('a full run writes no browser storage and logs no secret', async () => {
        const spy = spyStorage();
        try {
            const { secret, password, authStorage } = await runToDone();
            expectNoSecretLeak(spy, { secrets: [secret, password], authStorage });
        } finally {
            spy.restore();
        }
    });

    it('no secret reaches sessionStorage, localStorage, the console or ChurchTools', async () => {
        const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m));
        const stored = vi.spyOn(Storage.prototype, 'setItem');
        const h = await start(OLD);
        const record = recordSetup(h);
        await passDone(h.wrapper);
        const secrets = [PASSWORD_1, record.bodies[0]!.oauthClientSecret, record.answers[0]!.cleanupToken];
        const texts = [
            ...spies.flatMap((spy) => spy.mock.calls.map((call) => call.map((a) => (typeof a === 'string' ? a : JSON.stringify(a) ?? String(a))).join(' '))),
            ...stored.mock.calls.map((call) => call.join(' ')),
            ...h.writes.map((w) => w.value),
        ];
        for (const storage of [window.sessionStorage, window.localStorage]) {
            for (let i = 0; i < storage.length; i++) texts.push(storage.getItem(storage.key(i)!) ?? '');
        }
        for (const text of texts) for (const secret of secrets) expect(text).not.toContain(secret);
        expect(h.wrapper.html()).not.toContain(PASSWORD_1);
    });
});
