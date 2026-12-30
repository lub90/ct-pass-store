/**
 * App layer (mounted): the setup wizard, pages 1–10 and reconnect (wizard spec 5, 6). The whole app over the fake ChurchTools and the
 * fake backend (`settings-harness.ts`): what a page creates is really stored there, rights are really checked.
 */
import type { VueWrapper } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SetupBody, SetupDone } from '../backend/api';
import { BackendProblem, BackendUnreachable, UnexpectedResponse } from '../backend/problems';
import { CtHttpError, CtRateLimitedError, type Permissions } from 'ct-utils';
import { generateKeyPair } from '../crypto/keypair';
import ServiceUserPage from '@/wizard/steps/ServiceUserPage.vue';
import { ACCESS, button, SETTINGS, SETTINGS_ID, cleanup, click, ENCRYPTION_ID, ME, permissions, settle, start, STORE_ID, type HarnessOptions } from '../views/settings/settings-harness';
import { expectNoSecretLeak, spyStorage } from '../views/settings/storage-spy';

const generated = vi.hoisted(() => ({ count: 0 }));
vi.mock('./provision/password', () => ({
    // Distinct per call, so a test can tell the first password from a new one.
    generateServicePassword: vi.fn(() => `GeneratedServicePassword${++generated.count}xY`),
}));
const PASSWORD_1 = 'GeneratedServicePassword1xY';
const PASSWORD_2 = 'GeneratedServicePassword2xY';

vi.mock('../crypto/keypair', async (original) => ({
    ...(await original<typeof import('../crypto/keypair')>()),
    // RSA 4096 is slow; the key itself is tested in keypair.test.ts.
    generateKeyPair: vi.fn(async () => ({ publicKeyPem: PUBLIC_PEM, encryptedPrivateKeyPem: PRIVATE_PEM, password: KEY_PASSWORD })),
}));

const PUBLIC_PEM = '-----BEGIN PUBLIC KEY-----\nTESTPUBLIC\n-----END PUBLIC KEY-----\n';
const PRIVATE_PEM = '-----BEGIN ENCRYPTED PRIVATE KEY-----\nTESTPRIVATE\n-----END ENCRYPTED PRIVATE KEY-----\n';
const KEY_PASSWORD = 'Zm9vYmFyLWtleS1wYXNzd29yZC0yNA==';
const BACKEND_URL = 'https://pw.example';

const TEXT = {
    title: 'Einrichtung',
    waiting: 'Die Erweiterung wird gerade eingerichtet. Wende dich bei Fragen an die Verantwortlichen in deiner Gemeinde.',
    urlLabel: 'Backend-Adresse',
    check: 'Backend prüfen',
    createCategories: 'Kategorien anlegen',
    generate: 'Schlüsselpaar erzeugen',
    downloadPublic: 'Öffentlichen Schlüssel herunterladen',
    downloadPrivate: 'Privaten Schlüssel herunterladen',
    downloadFirst: 'Lade zuerst den privaten Schlüssel herunter. Erst dann kannst du das hier bestätigen.',
    confirmKey: 'Ich habe den privaten Schlüssel und das Passwort sicher und getrennt gespeichert.',
    next: 'Weiter',
    groupsSubmit: 'Gruppen einrichten',
    recheck: 'Erneut prüfen',
    someoneElse: 'Jemand anderes hat dieses Backend eingerichtet. Lösche config/credentials.php auf dem Server und beginne mit Schritt 2.',
    serviceSubmit: 'Dienstnutzer einrichten',
    manualDone: 'Ich habe das Passwort gesetzt',
    oauthCreate: 'OAuth-Client anlegen',
    connect: 'Backend verbinden',
    retry: 'Erneut versuchen',
    bindingLogin: 'Anmelden und prüfen',
    restart: 'Mit Schritt 2 neu beginnen',
    finish: 'Einrichtung abschließen',
    cronOnce: 'Der Token wird nur jetzt angezeigt.',
    cronMissed: 'Hier wurde der Token für den Web-Cron nicht angezeigt:',
};

/** A fresh instance: the operator, no settings value, the backend waiting for the setup. */
const FRESH: HarnessOptions = { path: '/', operator: true, settings: null, access: null, backendUnconfigured: true };

afterEach(cleanup);
beforeEach(() => void (generated.count = 0));

let objectUrls: Blob[];
let revoked: string[];
let clicked: { download: string; href: string }[];
beforeEach(() => {
    objectUrls = [];
    revoked = [];
    clicked = [];
    let n = 0;
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn((blob: Blob) => (objectUrls.push(blob), `blob:${ORIGIN_BLOB}/${++n}`)) });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn((url: string) => void revoked.push(url)) });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
        clicked.push({ download: this.download, href: this.href });
    });
});
const ORIGIN_BLOB = 'https://ct.example';

const heading = (w: VueWrapper) => w.find('.cps-setup__step').text();

async function typeUrl(w: VueWrapper, url: string): Promise<void> {
    await w.find<HTMLInputElement>('#cps-setup-backend-url').setValue(url);
    await settle();
}

async function passBackend(w: VueWrapper): Promise<void> {
    await typeUrl(w, BACKEND_URL);
    await click(w, TEXT.check);
}

async function passCategories(w: VueWrapper): Promise<void> {
    await passBackend(w);
    await click(w, TEXT.createCategories);
}

/** Step 8 after the `201`: confirms that the token is saved (or not needed) and goes on. */
async function confirmCron(w: VueWrapper): Promise<void> {
    await w.find<HTMLInputElement>('.cps-setup__cron-confirm input[type="checkbox"]').setValue(true);
    await settle();
    await click(w, TEXT.next);
}

async function passKeyUntilConfirmed(w: VueWrapper): Promise<void> {
    await passCategories(w);
    await click(w, TEXT.generate);
    await click(w, TEXT.downloadPrivate);
    await w.find<HTMLInputElement>('.cps-setup__confirm input[type="checkbox"]').setValue(true);
    await settle();
}

async function passKey(w: VueWrapper): Promise<void> {
    await passKeyUntilConfirmed(w);
    await click(w, TEXT.next);
}

/** Types into a role's person search, waits for the debounce and picks the option. */
async function pick(w: VueWrapper, role: 'users' | 'admins', query: string, name: string): Promise<void> {
    await w.find(`.cps-setup__group--${role} input[role="combobox"]`).setValue(query);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await settle();
    const option = w.find(`.cps-setup__group--${role}`).findAll('[role="option"]').find((o) => o.find('.ceu-picker__name').text() === name);
    if (!option) throw new Error(`No option „${name}“`);
    await option.trigger('click');
    await settle();
}

/** The O1 rights the operator holds directly (`applyPermissions`), as `authId → data IDs`. */
async function directRights(h: Awaited<ReturnType<typeof start>>, domain: 'person' | 'group_role', id: number): Promise<Map<number, number[] | null>> {
    return new Map((await h.fakeCt.domainPermissions(domain, id)).map((r) => [r.authId, r.dataId]));
}

const withoutRights = (...missing: ('view' | 'create custom category')[]): Permissions => {
    const base = permissions({ operator: true });
    for (const key of missing) base[key] = false;
    return base;
};

describe('the setup wizard: entry', () => {
    it('opens for the operator when the extension isn’t set up, whatever the path', async () => {
        const h = await start(FRESH);
        expect(h.wrapper.text()).toContain(TEXT.title);
        expect(heading(h.wrapper)).toBe('Schritt 2 von 10: Backend');
        expect(h.wrapper.text()).not.toContain(TEXT.waiting);
    });

    it('offers the operator „Sicherung wiederherstellen“ on its first page, which opens the backup page', async () => {
        const h = await start(FRESH);
        const link = h.wrapper.find('.cps-setup a[href$="/settings/backup"]');
        expect(link.text()).toBe('Sicherung wiederherstellen');
        await link.trigger('click');
        await settle();
        expect(h.router.currentRoute.value.path).toBe('/settings/backup');
        expect(h.wrapper.find('.cps-setup').exists()).toBe(false);
        expect(h.wrapper.find('main').text()).toContain('Sicherung zurückspielen');
    });

    it('the restore link in English', async () => {
        const h = await start({ ...FRESH, language: 'en' });
        expect(h.wrapper.find('.cps-setup a[href$="/settings/backup"]').text()).toBe('Restore a backup');
    });

    it('everyone else keeps the waiting text', async () => {
        const h = await start({ ...FRESH, operator: false });
        expect(h.wrapper.text()).toContain(TEXT.waiting);
        expect(h.wrapper.find('.cps-setup').exists()).toBe(false);
    });

    it('renders in English too', async () => {
        const h = await start({ ...FRESH, language: 'en' });
        expect(heading(h.wrapper)).toBe('Step 2 of 10: Backend');
        expect(button(h.wrapper, 'Check backend')).toBeDefined();
        await typeUrl(h.wrapper, BACKEND_URL);
        await click(h.wrapper, 'Check backend');
        expect(heading(h.wrapper)).toBe('Step 3 of 10: Categories');
        expect(button(h.wrapper, 'Create categories')).toBeDefined();
    });
});

describe('page 1: requirements', () => {
    it('names a missing „create custom category“ first, with its path, and doesn’t claim „no super admin“', async () => {
        const h = await start(FRESH);
        await passBackend(h.wrapper);
        // Rights change while the wizard is open: the check before the write step finds it.
        h.fakeCt.setPermissions(withoutRights('create custom category', 'view'));
        await click(h.wrapper, TEXT.createCategories);
        expect(heading(h.wrapper)).toBe('Schritt 1 von 10: Voraussetzungen');
        const items = h.wrapper.findAll('.cps-setup__missing li').map((li) => li.text());
        expect(items).toHaveLength(2);
        expect(items[0]).toContain('„Eigene Kategorien erstellen“');
        expect(items[0]).toContain('Personen & Gruppen → deine Person → Berechtigungen → CtPassStore');
        expect(items[1]).toContain('„Ansehen“');
        expect(items[1]).toContain('Personen & Gruppen → deine Person → Berechtigungen → CtPassStore');
        expect(h.wrapper.text()).not.toContain('kein Super-Admin');
        expect(h.wrapper.text()).toContain('Ob du Super-Admin bist, prüft der Assistent, sobald du „Eigene Kategorien erstellen“ hast.');
        // Nothing was written: not even the operator's view on all categories, the first step of creating them.
        expect((await directRights(h, 'person', ME)).size).toBe(0);
    });

    it('names a missing „view“ alone', async () => {
        const h = await start(FRESH);
        await passBackend(h.wrapper);
        h.fakeCt.setPermissions(withoutRights('view'));
        await click(h.wrapper, TEXT.createCategories);
        const items = h.wrapper.findAll('.cps-setup__missing li').map((li) => li.text());
        expect(items).toHaveLength(1);
        expect(items[0]).toContain('„Ansehen“');
    });

    it('says so when the person is no super admin', async () => {
        const h = await start(FRESH);
        await passBackend(h.wrapper);
        vi.spyOn(h.ct, 'permissionOrigins').mockResolvedValue([]);
        await click(h.wrapper, TEXT.createCategories);
        const items = h.wrapper.findAll('.cps-setup__missing li').map((li) => li.text());
        expect(items).toEqual([expect.stringContaining('Du bist in ChurchTools kein Super-Admin.')]);
    });

    it('„Erneut prüfen“ continues once the rights are back', async () => {
        const h = await start(FRESH);
        await passBackend(h.wrapper);
        h.fakeCt.setPermissions(withoutRights('view'));
        await click(h.wrapper, TEXT.createCategories);
        h.fakeCt.setPermissions(permissions({ operator: true }));
        await click(h.wrapper, TEXT.recheck);
        // The backend address stays in the session.
        expect(heading(h.wrapper)).toBe('Schritt 3 von 10: Kategorien');
    });
});

describe('page 2: backend', () => {
    const outcome = async (getSetup: HarnessOptions['getSetup']) => {
        const h = await start({ ...FRESH, ...(getSetup ? { getSetup } : {}) });
        await passBackend(h.wrapper);
        return h;
    };

    it('continues when the backend is ready', async () => {
        const h = await outcome(undefined);
        expect(heading(h.wrapper)).toBe('Schritt 3 von 10: Kategorien');
        expect(h.backendUrls).toContain(BACKEND_URL);
    });

    it('no answer: not reachable or certificate not trusted', async () => {
        const h = await outcome(() => Promise.reject(new BackendUnreachable()));
        expect(heading(h.wrapper)).toBe('Schritt 2 von 10: Backend');
        expect(h.wrapper.text()).toContain('Das Backend ist unter dieser Adresse nicht erreichbar, oder sein Zertifikat ist nicht vertrauenswürdig.');
    });

    it('another answer: not a CtPassStore backend', async () => {
        const h = await outcome(() => Promise.reject(new UnexpectedResponse(200)));
        expect(h.wrapper.text()).toContain('Unter dieser Adresse antwortet kein CtPassStore-Backend, das auf die Einrichtung wartet.');
    });

    it('409: names both causes (an interrupted earlier run, or someone else) and what to do', async () => {
        // Usually the operator's own run, interrupted after step 8 („Verbinden“) and resumed.
        const h = await start({ ...FRESH, backendUnconfigured: false });
        await passBackend(h.wrapper);
        expect(heading(h.wrapper)).toBe('Schritt 2 von 10: Backend');
        expect(h.wrapper.text()).toContain('Dieses Backend ist schon eingerichtet.');
        expect(h.wrapper.text()).toContain(
            'Meist ist das ein früherer Durchlauf dieses Assistenten, der nach „Verbinden“ unterbrochen wurde; es kann aber auch jemand anderes gewesen sein. Lösche in beiden Fällen config/credentials.php auf dem Server (per SFTP oder FTPS) und prüf erneut: Der Assistent macht dann weiter, wo er stand.',
        );
        expect(h.wrapper.text()).not.toContain(TEXT.someoneElse);
    });

    it('500 misconfigured: delete config/credentials.php, with the detail', async () => {
        const problem = Object.assign(new BackendProblem('misconfigured', 500), { detail: 'credentials.php is broken' });
        const h = await outcome(() => Promise.reject(problem));
        expect(h.wrapper.text()).toContain('Das Backend ist falsch konfiguriert. Lösche config/credentials.php und alte Dateien einer früheren Version auf dem Server, dann prüf erneut.');
        expect(h.wrapper.find('details').text()).toContain('credentials.php is broken');
    });

    it('another version: both named', async () => {
        const h = await outcome(() => Promise.resolve({ state: 'unconfigured', version: '1.3.0', tests: [] }));
        expect(h.wrapper.text()).toContain('Backend (Version 1.3.0) und Erweiterung (Version 0.1.0) passen nicht zusammen.');
    });

    it('a failed pre-check: named, with the backend’s message as plain text', async () => {
        const h = await outcome(() =>
            Promise.resolve({
                state: 'unconfigured',
                version: '0.1.4',
                tests: [
                    { name: 'PHP version and extensions', status: 'ok', message: '' },
                    { name: 'Config folder writable', status: 'fail', message: 'Make config/ <b>writable</b>.' },
                    { name: 'Cache folder', status: 'fail', message: '' },
                ],
            }),
        );
        expect(h.wrapper.text()).toContain('Diese Prüfungen des Backends sind fehlgeschlagen:');
        expect(h.wrapper.findAll('.cps-setup__failed li').map((li) => li.text())).toEqual(['Config folder writable: Make config/ <b>writable</b>.', 'Cache folder']);
        expect(h.wrapper.find('.cps-setup__failed b').exists()).toBe(false);
    });

    it('an address that breaks the rules is never contacted', async () => {
        const h = await start(FRESH);
        await typeUrl(h.wrapper, 'http://pw.example');
        expect(h.wrapper.text()).toContain('Die Adresse muss mit https:// beginnen.');
        expect(button(h.wrapper, TEXT.check)!.element.disabled).toBe(true);
        expect(h.backendUrls).toEqual([]);
    });
});

describe('page 3: categories', () => {
    it('creates the missing categories and grants O1 to the operator', async () => {
        const h = await start(FRESH);
        await passBackend(h.wrapper);
        expect(h.wrapper.text()).toContain('encryptionSettings');
        await click(h.wrapper, TEXT.createCategories);
        const names = (await h.fakeCt.as(ME, permissions({ operator: true })).categories(7)).map((c) => c.name);
        expect(names.sort()).toEqual(['access', 'encryptionSettings', 'passwordStore', 'settings']);
        // O1: the five data rights on all four categories, as the operator's own grant.
        const rights = await directRights(h, 'person', ME);
        for (const authId of [2055, 2056, 2057, 2058]) expect([...(rights.get(authId) ?? [])].sort()).toEqual([11, 12, ENCRYPTION_ID, STORE_ID]);
        expect(heading(h.wrapper)).toBe('Schritt 4 von 10: Schlüssel');
        const created = h.wrapper.findAll('.cps-setup__created li').map((li) => li.text());
        expect(created).toEqual([expect.stringContaining('encryptionSettings'), expect.stringContaining('passwordStore'), 'Rechte für Anna Admin (Person-ID 1): Daten in allen Kategorien von CtPassStore lesen, anlegen, ändern und löschen']);
        expect(created[0]).toContain(`ID ${ENCRYPTION_ID}`);
        // Not finished yet: whoever stops here may remove them.
        expect(h.wrapper.find('.cps-setup__created').text()).toContain('Wenn du die Einrichtung abbrichst, kannst du diese Objekte in ChurchTools von Hand entfernen.');
    });

    it('reuses existing categories and still grants O1', async () => {
        const h = await start({ ...FRESH, categories: ['settings', 'access', 'encryptionSettings', 'passwordStore'] });
        await passBackend(h.wrapper);
        expect(heading(h.wrapper)).toBe('Schritt 3 von 10: Kategorien');
        await click(h.wrapper, TEXT.createCategories);
        expect(heading(h.wrapper)).toBe('Schritt 4 von 10: Schlüssel');
        expect(h.wrapper.findAll('.cps-setup__created li').map((li) => li.text())).toEqual([expect.stringContaining('Rechte')]);
    });
});

describe('page 4: key', () => {
    it('offers both downloads, shows the password once and continues only after the checkbox', async () => {
        const h = await start(FRESH);
        await passCategories(h.wrapper);
        await click(h.wrapper, TEXT.generate);

        await click(h.wrapper, TEXT.downloadPublic);
        await click(h.wrapper, TEXT.downloadPrivate);
        expect(clicked.map((c) => c.download)).toEqual(['ctpassstore-public-key.pem', 'ctpassstore-private-key.pem']);
        // Each file holds what its name says: a mixed-up private key would be lost for good.
        expect(await Promise.all(objectUrls.map((blob) => blob.text()))).toEqual([PUBLIC_PEM, PRIVATE_PEM]);
        // Every object URL is revoked after its download.
        expect(revoked.sort()).toEqual(clicked.map((c) => c.href).sort());

        const field = h.wrapper.find<HTMLInputElement>('.cps-setup__password input');
        expect(field.element.value).toBe(KEY_PASSWORD);
        expect(h.wrapper.text()).toContain('Das Passwort wird nur jetzt angezeigt und nirgends gespeichert.');
        expect(h.wrapper.text()).toContain('Download-Ordner');

        expect(button(h.wrapper, TEXT.next)!.element.disabled).toBe(true);
        await h.wrapper.find<HTMLInputElement>('.cps-setup__confirm input[type="checkbox"]').setValue(true);
        await settle();
        expect(button(h.wrapper, TEXT.next)!.element.disabled).toBe(false);
        await click(h.wrapper, TEXT.next);

        const stored = (await h.fakeCt.as(ME, permissions({ operator: true })).values(7, ENCRYPTION_ID)).map((v) => JSON.parse(v.value) as unknown);
        expect(stored).toEqual([{ publicKey: PUBLIC_PEM }]);
        expect(heading(h.wrapper)).toBe('Schritt 5 von 10: Gruppen');
        // Gone from the page and never stored in the browser.
        expect(h.wrapper.html()).not.toContain(KEY_PASSWORD);
        for (const storage of [window.sessionStorage, window.localStorage]) {
            for (let i = 0; i < storage.length; i++) expect(storage.getItem(storage.key(i)!)).not.toContain(KEY_PASSWORD);
        }
    });

    it('the checkbox can only be ticked after the private key was downloaded, and the page says why', async () => {
        const h = await start(FRESH);
        await passCategories(h.wrapper);
        await click(h.wrapper, TEXT.generate);
        const box = () => h.wrapper.find<HTMLInputElement>('.cps-setup__confirm input[type="checkbox"]');
        const reason = () => {
            const id = box().attributes('aria-describedby');
            return id ? h.wrapper.find(`#${id}`).text() : null;
        };
        expect(box().element.disabled).toBe(true);
        expect(reason()).toBe(TEXT.downloadFirst);
        // The public key alone doesn't count: ChurchTools stores it anyway.
        await click(h.wrapper, TEXT.downloadPublic);
        expect(box().element.disabled).toBe(true);
        expect(button(h.wrapper, TEXT.next)!.element.disabled).toBe(true);

        await click(h.wrapper, TEXT.downloadPrivate);
        expect(box().element.disabled).toBe(false);
        expect(reason()).toBeNull();
        expect(h.wrapper.text()).not.toContain(TEXT.downloadFirst);
        // Downloaded, not yet confirmed.
        expect(button(h.wrapper, TEXT.next)!.element.disabled).toBe(true);
    });

    it('a new key pair needs its own download and confirmation', async () => {
        const h = await start(FRESH);
        await passKeyUntilConfirmed(h.wrapper);
        // The operator check fails, so the page is left without writing; coming back makes a new pair.
        h.fakeCt.setPermissions(withoutRights('view'));
        await click(h.wrapper, TEXT.next);
        expect(heading(h.wrapper)).toBe('Schritt 1 von 10: Voraussetzungen');
        h.fakeCt.setPermissions(permissions({ operator: true }));
        await click(h.wrapper, TEXT.recheck);
        expect(heading(h.wrapper)).toBe('Schritt 4 von 10: Schlüssel');
        await click(h.wrapper, TEXT.generate);
        const box = h.wrapper.find<HTMLInputElement>('.cps-setup__confirm input[type="checkbox"]').element;
        expect([box.checked, box.disabled]).toEqual([false, true]);
        expect(button(h.wrapper, TEXT.next)!.element.disabled).toBe(true);
    });

    it('says who needs the private key and that a lost one can’t be recovered; the downloads look like buttons', async () => {
        const h = await start(FRESH);
        await passCategories(h.wrapper);
        expect(h.wrapper.text()).toContain('ct-radius');
        expect(h.wrapper.text()).toContain('lässt sich nicht wiederherstellen');
        await click(h.wrapper, TEXT.generate);
        // Ghost buttons read as plain text next to the password field.
        for (const name of [TEXT.downloadPublic, TEXT.downloadPrivate]) expect(button(h.wrapper, name)!.classes()).not.toContain('ceu-btn--ghost');
        expect(button(h.wrapper, TEXT.downloadPrivate)!.classes()).toContain('ceu-btn--primary');
    });

    it('a failing operator check right before the key write writes nothing', async () => {
        const h = await start(FRESH);
        await passCategories(h.wrapper);
        await click(h.wrapper, TEXT.generate);
        await click(h.wrapper, TEXT.downloadPrivate);
        await h.wrapper.find<HTMLInputElement>('.cps-setup__confirm input[type="checkbox"]').setValue(true);
        await settle();
        h.fakeCt.setPermissions(withoutRights('view'));
        await click(h.wrapper, TEXT.next);
        expect(heading(h.wrapper)).toBe('Schritt 1 von 10: Voraussetzungen');
        expect(await h.fakeCt.as(ME, permissions({ operator: true })).values(7, ENCRYPTION_ID)).toEqual([]);
        expect(h.wrapper.html()).not.toContain(KEY_PASSWORD);
    });

    it('never logs the password or a key', async () => {
        const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m));
        const h = await start(FRESH);
        await passKey(h.wrapper);
        expect(heading(h.wrapper)).toBe('Schritt 5 von 10: Gruppen');
        for (const spy of spies) {
            for (const call of spy.mock.calls) {
                const text = call.map((a) => (typeof a === 'string' ? a : JSON.stringify(a) ?? String(a))).join(' ');
                for (const secret of [KEY_PASSWORD, 'TESTPRIVATE', 'TESTPUBLIC']) expect(text).not.toContain(secret);
            }
        }
    });

    it('skips with an existing key (it stays)', async () => {
        const h = await start({ ...FRESH, categories: ['settings', 'access', 'encryptionSettings', 'passwordStore'], publicKey: 'EXISTING' });
        await passBackend(h.wrapper);
        await click(h.wrapper, TEXT.createCategories);
        expect(heading(h.wrapper)).toBe('Schritt 5 von 10: Gruppen');
        const stored = await h.fakeCt.as(ME, permissions({ operator: true })).values(7, ENCRYPTION_ID);
        expect(stored.map((v) => JSON.parse(v.value) as unknown)).toEqual([{ publicKey: 'EXISTING' }]);
    });

    it('the key was stored but the answer got lost: the retry goes on and never says to delete the files', async () => {
        const h = await start(FRESH);
        await passKeyUntilConfirmed(h.wrapper);
        const create = h.ct.createValue;
        vi.spyOn(h.ct, 'createValue').mockImplementationOnce(async (...args) => {
            await create(...args);
            throw new CtHttpError(504, 'timeout');
        });
        await click(h.wrapper, TEXT.next);
        expect(heading(h.wrapper)).toBe('Schritt 4 von 10: Schlüssel');
        await click(h.wrapper, TEXT.next);
        expect(h.wrapper.text()).not.toContain('Inzwischen wurde ein anderer Schlüssel gespeichert');
        expect(heading(h.wrapper)).toBe('Schritt 5 von 10: Gruppen');
        const stored = await h.fakeCt.as(ME, permissions({ operator: true })).values(7, ENCRYPTION_ID);
        expect(stored.map((v) => JSON.parse(v.value) as unknown)).toEqual([{ publicKey: PUBLIC_PEM }]);
    });

    it('the key was stored with a lost answer and another tab stored one too: the files are to be kept, not deleted', async () => {
        const h = await start(FRESH);
        await passKeyUntilConfirmed(h.wrapper);
        const create = h.ct.createValue;
        vi.spyOn(h.ct, 'createValue').mockImplementationOnce(async (...args) => {
            await create(...args);
            throw new CtHttpError(504, 'timeout');
        });
        await click(h.wrapper, TEXT.next);
        await h.fakeCt.as(ME, permissions({ operator: true })).createValue(7, ENCRYPTION_ID, JSON.stringify({ publicKey: 'OTHER' }));
        await click(h.wrapper, TEXT.next);
        expect(h.wrapper.text()).toContain('Behalte die heruntergeladenen Dateien und das Passwort');
        expect(h.wrapper.text()).not.toContain('Lösch sie');
        const stored = await h.fakeCt.as(ME, permissions({ operator: true })).values(7, ENCRYPTION_ID);
        expect(stored.map((v) => JSON.parse(v.value) as unknown)).toEqual([{ publicKey: PUBLIC_PEM }, { publicKey: 'OTHER' }]);
    });

    it('a key written meanwhile (another tab) is kept, not replaced', async () => {
        const h = await start(FRESH);
        await passCategories(h.wrapper);
        await click(h.wrapper, TEXT.generate);
        await h.fakeCt.as(ME, permissions({ operator: true })).createValue(7, ENCRYPTION_ID, JSON.stringify({ publicKey: 'OTHER' }));
        await click(h.wrapper, TEXT.downloadPrivate);
        await h.wrapper.find<HTMLInputElement>('.cps-setup__confirm input[type="checkbox"]').setValue(true);
        await settle();
        await click(h.wrapper, TEXT.next);
        const stored = await h.fakeCt.as(ME, permissions({ operator: true })).values(7, ENCRYPTION_ID);
        expect(stored.map((v) => JSON.parse(v.value) as unknown)).toEqual([{ publicKey: 'OTHER' }]);
        // The files downloaded here belong to no stored key: the page says so before it goes on.
        expect(h.wrapper.text()).toContain('Inzwischen wurde ein anderer Schlüssel gespeichert');
        expect(h.wrapper.html()).not.toContain(KEY_PASSWORD);
        await click(h.wrapper, TEXT.next);
        expect(heading(h.wrapper)).toBe('Schritt 5 von 10: Gruppen');
    });
});

describe('page 5: groups', () => {
    it('preselects the operator in admins and doesn’t let them be removed', async () => {
        const h = await start(FRESH);
        await passKey(h.wrapper);
        const admins = h.wrapper.find('.cps-setup__group--admins');
        expect(admins.find<HTMLInputElement>('#cps-setup-admins-name').element.value).toBe('CtPassStore Admins');
        expect(h.wrapper.find<HTMLInputElement>('#cps-setup-users-name').element.value).toBe('CtPassStore Nutzer');
        const members = admins.findAll('.cps-setup__members li');
        expect(members.map((m) => m.text())).toEqual([expect.stringContaining('Anna Admin')]);
        expect(members[0]!.find('button').exists()).toBe(false);
        expect(members[0]!.find('input').exists()).toBe(false);
    });

    it('creates both groups, grants their rights, writes access right away and continues', async () => {
        const h = await start(FRESH);
        await passKey(h.wrapper);
        await click(h.wrapper, TEXT.groupsSubmit);

        const access = (await h.all('access'))[0]!.value as { groups: Record<string, { groupId: number; createdBySetup: boolean }>; revision: number };
        expect(access.revision).toBe(1);
        const { users, admins } = access.groups;
        expect(users!.createdBySetup).toBe(true);
        expect(admins!.createdBySetup).toBe(true);
        // W11: the operator is a member of the admin group.
        expect((await h.fakeCt.groupMembers(admins!.groupId)).map((m) => m.id)).toEqual([ME]);
        // U1, U2 on every role of the users group; A1, A2, A5 on the admins'; no login right yet (step 7).
        for (const role of await h.fakeCt.groupRoles(users!.groupId)) {
            const rights = await directRights(h, 'group_role', role.id);
            expect([...rights.keys()].sort()).toEqual([2050, 2051, 2055]);
            expect(rights.get(2055)).toEqual([11]);
        }
        for (const role of await h.fakeCt.groupRoles(admins!.groupId)) {
            const rights = await directRights(h, 'group_role', role.id);
            expect([...rights.keys()].sort((a, b) => a - b)).toEqual([105, 2050, 2051, 2055]);
            expect([...rights.get(2055)!].sort()).toEqual([11, 12]);
            expect(rights.get(105)).toEqual([users!.groupId]);
        }
        expect(heading(h.wrapper)).toBe('Schritt 6 von 10: Dienstnutzer');
        const created = h.wrapper.findAll('.cps-setup__created li').map((li) => li.text());
        expect(created).toContainEqual(expect.stringContaining('„CtPassStore Nutzer“'));
        expect(created).toContainEqual(expect.stringContaining('„CtPassStore Admins“'));
    });

    it('a group without roles: the page says so and stays', async () => {
        const h = await start(FRESH);
        await passKey(h.wrapper);
        vi.spyOn(h.ct, 'groupRoles').mockResolvedValue([]);
        await click(h.wrapper, TEXT.groupsSubmit);
        await vi.waitFor(() => expect(h.wrapper.text()).toContain('Die Gruppe hat keine Rolle, der Rechte gegeben werden können.'));
        expect(heading(h.wrapper)).toBe('Schritt 5 von 10: Gruppen');
    });

    it('a grant ChurchTools silently ignores: failure shown; after a reload the stored groups are granted again, none created twice', async () => {
        const h = await start(FRESH);
        await passKey(h.wrapper);
        const apply = h.ct.applyPermissions.bind(h.ct);
        // Bulk answers 204 for IDs it ignores: only the read-back can tell.
        vi.spyOn(h.ct, 'applyPermissions').mockImplementation((changes) => (changes.some((c) => c.domainType === 'group_role') ? Promise.resolve() : apply(changes)));
        await click(h.wrapper, TEXT.groupsSubmit);
        // The read-back waits for ChurchTools' rights cache before it gives up.
        await vi.waitFor(() => expect(h.wrapper.text()).toContain('Die Rechte der Gruppe „CtPassStore Nutzer“ sind in ChurchTools nicht angekommen'), { timeout: 12_000 });
        expect(heading(h.wrapper)).toBe('Schritt 5 von 10: Gruppen');
        // Wizard spec 5 step 5: access holds both groups as soon as they exist, before any grant.
        const first = (await h.all('access'))[0]!.value as { groups: Record<string, { groupId: number; createdBySetup: boolean }> };
        const { users, admins } = first.groups;
        expect(users!.createdBySetup && admins!.createdBySetup).toBe(true);

        vi.mocked(h.ct.applyPermissions).mockImplementation(apply);
        const w = await h.remount();
        // The stored groups exist but their rights didn't read back: the groups page again, with both groups kept.
        expect(heading(w)).toBe('Schritt 2 von 10: Backend');
        await passBackend(w);
        expect(heading(w)).toBe('Schritt 5 von 10: Gruppen');
        expect(w.find('#cps-setup-users-name').exists()).toBe(false);
        expect(w.find('#cps-setup-admins-name').exists()).toBe(false);
        await click(w, TEXT.groupsSubmit);
        expect(heading(w)).toBe('Schritt 6 von 10: Dienstnutzer');
        const after = (await h.all('access'))[0]!.value as { groups: Record<string, { groupId: number }> };
        expect(after.groups.users!.groupId).toBe(users!.groupId);
        expect(after.groups.admins!.groupId).toBe(admins!.groupId);
        // No third group: the next free ID is still free.
        await expect(h.fakeCt.groupDetails(Math.max(users!.groupId, admins!.groupId) + 1)).rejects.toMatchObject({ status: 404 });
        for (const role of await h.fakeCt.groupRoles(users!.groupId)) expect([...(await directRights(h, 'group_role', role.id)).keys()].sort()).toEqual([2050, 2051, 2055]);
    }, 20_000);

    it('picked people become members of a new group; the operator row in admins stays fixed', async () => {
        const h = await start({ ...FRESH, persons: [{ id: 2, firstName: 'Bernd', lastName: 'Mulde' }, { id: 3, firstName: 'Clara', lastName: 'Kern' }] });
        await passKey(h.wrapper);
        await pick(h.wrapper, 'users', 'Mul', 'Bernd Mulde');
        await pick(h.wrapper, 'users', 'Ker', 'Clara Kern');
        await pick(h.wrapper, 'admins', 'Ker', 'Clara Kern');
        const users = h.wrapper.find('.cps-setup__group--users');
        expect(users.findAll('.cps-setup__members li').map((li) => li.text())).toEqual([expect.stringContaining('Bernd Mulde'), expect.stringContaining('Clara Kern')]);
        // A picked person can be removed again; the operator can't.
        await click(h.wrapper, 'Bernd Mulde entfernen');
        expect(button(h.wrapper, 'Anna Admin entfernen')).toBeUndefined();
        await click(h.wrapper, TEXT.groupsSubmit);
        const access = (await h.all('access'))[0]!.value as { groups: Record<string, { groupId: number }> };
        // Members get the group type's default role (without one even members can't read the group).
        expect(h.fakeCt.memberRoles(access.groups.users!.groupId)).toEqual([{ personId: 3, roleId: 901 }]);
        expect(h.fakeCt.memberRoles(access.groups.admins!.groupId)).toEqual([
            { personId: ME, roleId: 901 },
            { personId: 3, roleId: 901 },
        ]);
    });

    it('picked people who aren’t members of a chosen existing group are added; members stay as they are', async () => {
        const h = await start({
            ...FRESH,
            persons: [{ id: 2, firstName: 'Bernd', lastName: 'Mulde' }, { id: 3, firstName: 'Clara', lastName: 'Kern' }],
            groups: [{ id: 60, name: 'Gemeinde', memberIds: [2] }],
            groupRoles: [{ id: 600, groupId: 60, isDefault: true }],
            viewGroupIds: [60],
        });
        await passKey(h.wrapper);
        const users = h.wrapper.find('.cps-setup__group--users');
        await users.find<HTMLInputElement>('input[type="radio"][value="existing"]').setValue(true);
        await settle();
        await users.find<HTMLInputElement>('input[inputmode="numeric"]').setValue('60');
        await users.find<HTMLInputElement>('input[inputmode="numeric"]').trigger('change');
        await settle();
        await pick(h.wrapper, 'users', 'Mul', 'Bernd Mulde');
        await pick(h.wrapper, 'users', 'Ker', 'Clara Kern');
        await click(h.wrapper, TEXT.groupsSubmit);
        expect((await h.fakeCt.groupMembers(60)).map((m) => m.id).sort()).toEqual([2, 3]);
        // Bernd was a member already and keeps his membership as it was (no new role).
        expect(h.fakeCt.memberRoles(60)).toEqual([{ personId: 3, roleId: 901 }]);
    });

    it('a failing operator check right before the groups write writes nothing', async () => {
        const h = await start(FRESH);
        await passKey(h.wrapper);
        h.fakeCt.setPermissions(withoutRights('create custom category'));
        await click(h.wrapper, TEXT.groupsSubmit);
        expect(heading(h.wrapper)).toBe('Schritt 1 von 10: Voraussetzungen');
        expect(await h.all('access')).toEqual([]);
        expect(h.wrapper.findAll('.cps-setup__created li').map((li) => li.text()).filter((c) => c.startsWith('Gruppe'))).toEqual([]);
        await expect(h.fakeCt.groupDetails(1)).rejects.toMatchObject({ status: 404 });
    });

    it('after a reload reuses the stored group and creates only the one that is gone', async () => {
        const h = await start({
            ...FRESH,
            categories: ['settings', 'access', 'encryptionSettings', 'passwordStore'],
            publicKey: 'EXISTING',
            access: { schema: 2, revision: 3, groups: { users: { groupId: 40, createdBySetup: true }, admins: { groupId: 41, createdBySetup: true } }, machineClients: [] },
            // Group 50 only moves the fake's next free ID past the gone 41.
            groups: [
                { id: 40, name: 'Gemeinde', memberIds: [] },
                { id: 50, name: 'Andere', memberIds: [] },
            ],
            groupRoles: [{ id: 400, groupId: 40, isDefault: true }],
        });
        await passBackend(h.wrapper);
        await click(h.wrapper, TEXT.createCategories);
        expect(heading(h.wrapper)).toBe('Schritt 5 von 10: Gruppen');
        expect(h.wrapper.find('.cps-setup__group--users').text()).toContain('Gemeinde');
        expect(h.wrapper.find('#cps-setup-users-name').exists()).toBe(false);
        await click(h.wrapper, TEXT.groupsSubmit);
        const access = (await h.all('access'))[0]!.value as { revision: number; groups: Record<string, { groupId: number; createdBySetup: boolean }> };
        expect(access.revision).toBe(4);
        expect(access.groups.users).toEqual({ groupId: 40, createdBySetup: true });
        // The admin group is a new one (the fake hands out the next free ID), with the operator; the users group isn't created.
        expect(access.groups.admins!.createdBySetup).toBe(true);
        expect((await h.fakeCt.groupMembers(access.groups.admins!.groupId)).map((m) => m.id)).toEqual([ME]);
        const created = h.wrapper.findAll('.cps-setup__created li').map((li) => li.text());
        expect(created.filter((c) => c.startsWith('Gruppe'))).toEqual([expect.stringContaining('„CtPassStore Admins“')]);
        expect([...(await directRights(h, 'group_role', 400)).keys()].sort()).toEqual([2050, 2051, 2055]);
        expect(heading(h.wrapper)).toBe('Schritt 6 von 10: Dienstnutzer');
    });

    it('an existing group chosen for the admins gets the operator as a member', async () => {
        const h = await start({
            ...FRESH,
            groups: [{ id: 60, name: 'Leitung', memberIds: [] }],
            groupRoles: [{ id: 600, groupId: 60, isDefault: true }],
            // Reading the members of a group the operator isn't in needs „view group“.
            viewGroupIds: [60],
        });
        await passKey(h.wrapper);
        const admins = h.wrapper.find('.cps-setup__group--admins');
        await admins.find<HTMLInputElement>('input[type="radio"][value="existing"]').setValue(true);
        await settle();
        await admins.find<HTMLInputElement>('input[inputmode="numeric"]').setValue('60');
        await admins.find<HTMLInputElement>('input[inputmode="numeric"]').trigger('change');
        await settle();
        expect(admins.text()).toContain('Gruppe: Leitung');
        await click(h.wrapper, TEXT.groupsSubmit);
        const access = (await h.all('access'))[0]!.value as { groups: Record<string, { groupId: number; createdBySetup: boolean }> };
        expect(access.groups.admins).toEqual({ groupId: 60, createdBySetup: false });
        expect((await h.fakeCt.groupMembers(60)).map((m) => m.id)).toEqual([ME]);
    });
});

// ---- Pages 6–10 and reconnect -----------------------------------------------------------------------------------

/** A fresh instance whose backend accepts the first generated password, and whose login popup works. */
const FULL: HarnessOptions = { ...FRESH, setupLogin: { serviceLogin: 'ctpassstore-api', servicePassword: PASSWORD_1 }, popupLogin: true };
/** The login right (`churchcore:login to external system`) in the fake's catalog. */
const LOGIN_AUTH_ID = 104;
const SETTINGS_KEYS = ['allowCustomPassword', 'oauthClientId', 'passwordLength', 'requirePasswordForPasswordChange', 'revision', 'schema'];

async function passGroups(w: VueWrapper): Promise<void> {
    await passKey(w);
    await click(w, TEXT.groupsSubmit);
}

async function chooseStatus(w: VueWrapper, id = '1'): Promise<void> {
    await w.find<HTMLSelectElement>('#cps-setup-service-status').setValue(id);
    await settle();
}

async function passServiceUser(w: VueWrapper): Promise<void> {
    await passGroups(w);
    await chooseStatus(w);
    await click(w, TEXT.serviceSubmit);
}

async function passOAuth(w: VueWrapper): Promise<void> {
    await passServiceUser(w);
    await click(w, TEXT.oauthCreate);
}

async function passConnect(w: VueWrapper): Promise<void> {
    await passOAuth(w);
    await click(w, TEXT.connect);
    await confirmCron(w);
}

async function passBinding(w: VueWrapper): Promise<void> {
    await passConnect(w);
    await click(w, TEXT.bindingLogin);
}

type Harness = Awaited<ReturnType<typeof start>>;

/** Every body sent to `POST /v1/setup` and every answer (the cron token is in the answer only). */
function recordSetup(h: Harness): { bodies: SetupBody[]; answers: SetupDone[] } {
    const record = { bodies: [] as SetupBody[], answers: [] as SetupDone[] };
    const real = h.fakeBackend.postSetup;
    vi.spyOn(h.fakeBackend, 'postSetup').mockImplementation(async (body) => {
        record.bodies.push({ ...body });
        const answer = await real(body);
        record.answers.push(answer);
        return answer;
    });
    return record;
}

/** The persons named „CtPassStore API“ ChurchTools has. */
async function serviceUsers(h: Harness): Promise<number[]> {
    const found: number[] = [];
    for (let id = 1; id < 20; id++) {
        try {
            if ((await h.fakeCt.personCmsUserId(id)).startsWith('ctpassstore-api')) found.push(id);
        } catch {
            // No such person.
        }
    }
    return found;
}

const storedSettings = async (h: Harness): Promise<Record<string, unknown> | undefined> => (await h.all('settings'))[0]?.value as Record<string, unknown> | undefined;
const storedAccess = async (h: Harness) =>
    (await h.all('access'))[0]!.value as { revision: number; groups: Record<string, { groupId: number }>; serviceUser?: { personId: number; createdBySetup: boolean } };

describe('page 6: service user', () => {
    it('asks for the status without a preselection, not for department or campus when there is one of each', async () => {
        const h = await start(FULL);
        await passGroups(h.wrapper);
        expect(heading(h.wrapper)).toBe('Schritt 6 von 10: Dienstnutzer');
        const status = h.wrapper.find<HTMLSelectElement>('#cps-setup-service-status');
        expect(status.element.value).toBe('');
        expect(status.findAll('option').map((o) => o.text())).toEqual(['Bitte wählen', 'Interessent', 'Freund']);
        expect(h.wrapper.find('#cps-setup-service-department').exists()).toBe(false);
        expect(h.wrapper.find('#cps-setup-service-campus').exists()).toBe(false);
        expect(button(h.wrapper, TEXT.serviceSubmit)!.element.disabled).toBe(true);

        await chooseStatus(h.wrapper);
        await click(h.wrapper, TEXT.serviceSubmit);
        expect(heading(h.wrapper)).toBe('Schritt 7 von 10: OAuth-Client');
        const [personId] = await serviceUsers(h);
        expect(personId).toBeDefined();
        expect(await h.fakeCt.personCmsUserId(personId!)).toBe('ctpassstore-api');
        expect((await storedAccess(h)).serviceUser).toEqual({ personId, createdBySetup: true });
        // S1–S4 on the person; the password was set with setPersonPassword.
        expect([...(await directRights(h, 'person', personId!)).keys()].sort((a, b) => a - b)).toEqual(expect.arrayContaining([2050, 2051, 2055]));
        expect(h.fakeCt.passwordsSet()).toEqual([personId]);
        expect(h.wrapper.findAll('.cps-setup__created li').map((li) => li.text())).toContainEqual(expect.stringContaining('„CtPassStore API“'));
    });

    it('asks for department and campus when there are several', async () => {
        const h = await start({
            ...FULL,
            masterdata: {
                statuses: [{ id: 3, name: 'Mitarbeiter' }],
                departments: [
                    { id: 1, name: 'Nord' },
                    { id: 2, name: 'Süd' },
                ],
                campuses: [
                    { id: 0, name: 'Hauptstandort' },
                    { id: 5, name: 'Zweitstandort' },
                ],
            },
        });
        await passGroups(h.wrapper);
        const department = h.wrapper.find<HTMLSelectElement>('#cps-setup-service-department');
        const campus = h.wrapper.find<HTMLSelectElement>('#cps-setup-service-campus');
        expect(department.element.value).toBe('');
        expect(campus.element.value).toBe('');
        await chooseStatus(h.wrapper, '3');
        expect(button(h.wrapper, TEXT.serviceSubmit)!.element.disabled).toBe(true);
        await department.setValue('2');
        await campus.setValue('5');
        await settle();
        await click(h.wrapper, TEXT.serviceSubmit);
        expect(heading(h.wrapper)).toBe('Schritt 7 von 10: OAuth-Client');
    });

    it('no department in ChurchTools: says so and offers nothing to submit', async () => {
        const h = await start({ ...FULL, masterdata: { statuses: [{ id: 0, name: 'Interessent' }], departments: [], campuses: [{ id: 0, name: 'Hauptstandort' }] } });
        await passGroups(h.wrapper);
        expect(h.wrapper.text()).toContain('In ChurchTools gibt es keine Abteilung.');
        expect(button(h.wrapper, TEXT.serviceSubmit)).toBeUndefined();
    });

    it('the manual password step shows the password, a copy button and the person’s link when setPersonPassword fails', async () => {
        const h = await start({ ...FULL, ajaxDisabled: true });
        await passGroups(h.wrapper);
        await chooseStatus(h.wrapper);
        await click(h.wrapper, TEXT.serviceSubmit);
        expect(heading(h.wrapper)).toBe('Schritt 6 von 10: Dienstnutzer');
        const [personId] = await serviceUsers(h);
        expect(h.wrapper.find<HTMLInputElement>('.cps-setup__service-password input').element.value).toBe(PASSWORD_1);
        expect(h.wrapper.find('.cps-setup__service-password button[aria-label="Passwort kopieren"]').exists()).toBe(true);
        const link = h.wrapper.find<HTMLAnchorElement>('a.cps-setup__person-link');
        expect(link.attributes('href')).toBe(`https://ct.example/persons/${personId}`);
        expect(link.attributes('rel')).toContain('noopener');
        await click(h.wrapper, TEXT.manualDone);
        expect(heading(h.wrapper)).toBe('Schritt 7 von 10: OAuth-Client');
        expect(h.wrapper.html()).not.toContain(PASSWORD_1);
    });

    it('writes access.serviceUser right after creating the person: after a failed grant and a reload no second person is created', async () => {
        const h = await start(FULL);
        await passGroups(h.wrapper);
        const apply = h.ct.applyPermissions.bind(h.ct);
        vi.spyOn(h.ct, 'applyPermissions').mockRejectedValueOnce(new Error('boom'));
        await chooseStatus(h.wrapper);
        await click(h.wrapper, TEXT.serviceSubmit);
        expect(h.wrapper.text()).toContain('Das hat nicht geklappt');
        const [personId] = await serviceUsers(h);
        expect((await storedAccess(h)).serviceUser).toEqual({ personId, createdBySetup: true });
        expect(h.fakeCt.passwordsSet()).toEqual([]);

        vi.mocked(h.ct.applyPermissions).mockImplementation(apply);
        const w = await h.remount();
        await passBackend(w);
        expect(heading(w)).toBe('Schritt 6 von 10: Dienstnutzer');
        // The stored person is reused: no status to choose, a new password.
        expect(w.find('#cps-setup-service-status').exists()).toBe(false);
        expect(w.text()).toContain(`Person ${personId}`);
        await click(w, TEXT.serviceSubmit);
        expect(heading(w)).toBe('Schritt 7 von 10: OAuth-Client');
        expect(await serviceUsers(h)).toEqual([personId]);
        expect(h.fakeCt.passwordsSet()).toEqual([personId]);
    });

    it('rights the backend refuses (from the status): explained, and retrying alone won’t help', async () => {
        const h = await start({ ...FULL, statusSecurityLevels: { 1: 2 } });
        await passGroups(h.wrapper);
        await chooseStatus(h.wrapper, '1');
        await click(h.wrapper, TEXT.serviceSubmit);
        expect(h.wrapper.text()).toContain('Der Dienstnutzer hat Rechte, die das Backend ablehnt (churchdb:security level person)');
        expect(h.wrapper.text()).toContain('Entferne sie in ChurchTools; ein neuer Versuch allein hilft nicht.');
        // No password is set for a service user the backend would refuse.
        expect(h.fakeCt.passwordsSet()).toEqual([]);
    });
});

/** The service-user page's own state, set by a test while the step runs. */
interface PageState {
    stored: unknown;
    storedChoice: 'new' | 'reuse';
}

describe('page 6: a stored service user the wizard didn’t create (wizard spec 5 rule 8)', () => {
    const VICTIM = 9;
    const VERA = { id: VICTIM, firstName: 'Vera', lastName: 'Victim', cmsUserId: 'vera', statusId: 1 };
    const USE = 'input[type="radio"][value="reuse"]';
    const NEW = 'input[type="radio"][value="new"]';

    /** Someone with write on `access` points `access.serviceUser` at another person. */
    async function plantServiceUser(h: Harness, personId: number): Promise<void> {
        const [value] = await h.fakeCt.values(7, 12);
        const access = JSON.parse(value!.value) as { revision: number };
        await h.fakeCt.updateValue(7, 12, value!.id, JSON.stringify({ ...access, serviceUser: { personId, createdBySetup: true }, revision: access.revision + 1 }));
    }

    /** Setup resumed (reload) after the groups, with `access.serviceUser` planted. */
    async function resumeWithPlanted(options: Partial<HarnessOptions> = {}): Promise<{ h: Harness; w: VueWrapper }> {
        const h = await start({ ...FULL, persons: [VERA], ...options });
        await passGroups(h.wrapper);
        await plantServiceUser(h, VICTIM);
        const w = await h.remount();
        await passBackend(w);
        return { h, w };
    }

    it('names the person, defaults to a new service user, and does nothing to the stored one', async () => {
        const { h, w } = await resumeWithPlanted();
        expect(heading(w)).toBe('Schritt 6 von 10: Dienstnutzer');
        const shown = w.find('.cps-setup__stored-user').text();
        for (const part of ['Vera', 'Victim', 'vera', String(VICTIM)]) expect(shown).toContain(part);
        expect(w.find<HTMLInputElement>(NEW).element.checked).toBe(true);
        expect(w.find<HTMLInputElement>(USE).element.checked).toBe(false);
        expect(w.text()).not.toContain(`Bleibt: Person ${VICTIM}`);
        // Nothing happens until the operator submits.
        expect(h.fakeCt.passwordsSet()).toEqual([]);
        expect(await h.fakeCt.domainPermissions('person', VICTIM)).toEqual([]);

        await chooseStatus(w);
        await click(w, TEXT.serviceSubmit);
        expect(heading(w)).toBe('Schritt 7 von 10: OAuth-Client');
        const [personId] = await serviceUsers(h);
        expect(personId).not.toBe(VICTIM);
        expect((await storedAccess(h)).serviceUser).toEqual({ personId, createdBySetup: true });
        expect(await h.fakeCt.domainPermissions('person', VICTIM)).toEqual([]);
        expect(h.fakeCt.passwordsSet()).toEqual([personId]);
    });

    it('a stored person that can’t be read: class and status, never the message', async () => {
        const h = await start({ ...FULL, persons: [VERA] });
        await passGroups(h.wrapper);
        await plantServiceUser(h, VICTIM);
        vi.spyOn(h.ct, 'personLogin').mockRejectedValueOnce(new CtHttpError(500, 'SECRET'));
        const w = await h.remount();
        await passBackend(w);
        expect(heading(w)).toBe('Schritt 6 von 10: Dienstnutzer');
        expect(w.text()).toContain('(CtHttpError, HTTP 500)');
        expect(w.text()).not.toContain('SECRET');
    });

    it('only an explicit „use this person“ reuses it', async () => {
        const { h, w } = await resumeWithPlanted();
        await w.find<HTMLInputElement>(USE).setValue(true);
        await settle();
        expect(w.find('#cps-setup-service-status').exists()).toBe(false);
        await click(w, TEXT.serviceSubmit);
        expect(heading(w)).toBe('Schritt 7 von 10: OAuth-Client');
        expect(h.fakeCt.passwordsSet()).toEqual([VICTIM]);
        expect(await serviceUsers(h)).toEqual([]);
        // The planted `createdBySetup: true` isn't carried over: the wizard didn't create this person.
        expect((await storedAccess(h)).serviceUser).toEqual({ personId: VICTIM, createdBySetup: false });
    });

    it.each([
        ['confirmed, without our login', 'vera', true],
        ['with one of our logins, reused without asking', 'ctpassstore-api-4', false],
    ])('a planted super admin (%s) is stopped by the excess check: no S1–S4, no password', async (_name, cmsUserId, confirm) => {
        const { h, w } = await resumeWithPlanted({ persons: [{ ...VERA, cmsUserId }], superAdmins: [VICTIM] });
        const apply = vi.spyOn(h.ct, 'applyPermissions');
        const setPassword = vi.spyOn(h.ct, 'setPersonPassword');
        if (confirm) {
            await w.find<HTMLInputElement>(USE).setValue(true);
            await settle();
        } else expect(w.find(USE).exists()).toBe(false);
        await click(w, TEXT.serviceSubmit);
        expect(heading(w)).toBe('Schritt 6 von 10: Dienstnutzer');
        expect(w.text()).toContain('Rechte, die das Backend ablehnt');
        expect(apply).not.toHaveBeenCalled();
        expect(setPassword).not.toHaveBeenCalled();
        expect(await h.fakeCt.domainPermissions('person', VICTIM)).toEqual([]);
    });

    it('a refused person the operator picked: suggests a new service user instead of removing its rights', async () => {
        const { w } = await resumeWithPlanted({ statusSecurityLevels: { 1: 2 } });
        await w.find<HTMLInputElement>(USE).setValue(true);
        await settle();
        await click(w, TEXT.serviceSubmit);
        expect(w.text()).toContain('Die gewählte Person hat Rechte, die das Backend ablehnt (churchdb:security level person). Wähl „Neuen Dienstnutzer anlegen“, statt ihr diese Rechte zu entziehen: Der Assistent hat sie nicht angelegt.');
        expect(w.text()).not.toContain('Entferne sie in ChurchTools');
    });

    it.each([
        ['the stored person is read again (no choice holds)', (page: PageState) => void (page.stored = null)],
        ['the choice flips to a new service user', (page: PageState) => void (page.storedChoice = 'new')],
    ])('the choice changes while the step runs (%s): stops with an error, creates nobody', async (_name, change) => {
        const { h, w } = await resumeWithPlanted();
        await w.find<HTMLInputElement>(USE).setValue(true);
        await settle();
        const page = w.findComponent(ServiceUserPage).vm as unknown as PageState;
        const catalog = h.ct.permissionDefinitions.bind(h.ct);
        vi.spyOn(h.ct, 'permissionDefinitions').mockImplementationOnce(async () => {
            change(page);
            return catalog();
        });
        const create = vi.spyOn(h.ct, 'createPerson');
        await click(w, TEXT.serviceSubmit);
        expect(heading(w)).toBe('Schritt 6 von 10: Dienstnutzer');
        expect(w.text()).toContain('Die Auswahl hat sich geändert, während der Schritt lief. Prüf sie und versuch es noch einmal.');
        expect(create).not.toHaveBeenCalled();
        expect(h.fakeCt.passwordsSet()).toEqual([]);
        expect(await serviceUsers(h)).toEqual([]);
    });

    it('a confirmed person with refused rights gets neither S1–S4 nor a new password', async () => {
        const { h, w } = await resumeWithPlanted({ statusSecurityLevels: { 1: 2 } });
        const apply = vi.spyOn(h.ct, 'applyPermissions');
        const setPassword = vi.spyOn(h.ct, 'setPersonPassword');
        await w.find<HTMLInputElement>(USE).setValue(true);
        await settle();
        await click(w, TEXT.serviceSubmit);
        expect(w.text()).toContain('Die gewählte Person hat Rechte, die das Backend ablehnt (churchdb:security level person)');
        expect(apply).not.toHaveBeenCalled();
        expect(setPassword).not.toHaveBeenCalled();
        expect(await h.fakeCt.domainPermissions('person', VICTIM)).toEqual([]);
    });

    it.each([
        ['a confirmed foreign person', 'vera', true, 'Vera Victim', 'vera'],
        ['a person with our login', 'ctpassstore-api-4', false, 'Vera Victim', 'ctpassstore-api-4'],
    ])('refused rights appear after the grant (%s): the error says the granted rights stay on the person and must be removed by hand, no password', async (_name, cmsUserId, confirm, fullName, login) => {
        const { h, w } = await resumeWithPlanted({ persons: [{ ...VERA, cmsUserId }] });
        const origins = h.ct.permissionOrigins.bind(h.ct);
        const apply = vi.spyOn(h.ct, 'applyPermissions');
        vi.spyOn(h.ct, 'permissionOrigins').mockImplementation(async (personId) => {
            const real = await origins(personId);
            // After the grant a status or group gives the person a refused level.
            return apply.mock.calls.length === 0 ? real : real.map((o) => (o.auth === 'security level person' ? { ...o, effectiveValue: [2] } : o));
        });
        const setPassword = vi.spyOn(h.ct, 'setPersonPassword');
        if (confirm) {
            await w.find<HTMLInputElement>(USE).setValue(true);
            await settle();
        }
        await click(w, TEXT.serviceSubmit);
        expect(heading(w)).toBe('Schritt 6 von 10: Dienstnutzer');
        expect(apply).toHaveBeenCalled();
        expect(w.text()).toContain(`Die Rechte, die der Assistent „${fullName}“ (Login ${login}) gerade gegeben hat, bleiben bei dieser Person`);
        expect(w.text()).toContain('Entferne sie von Hand in ChurchTools bei den Berechtigungen der Person.');
        expect(setPassword).not.toHaveBeenCalled();
    });

    it('rights not effective after the grant: the same notice', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
            const { h, w } = await resumeWithPlanted();
            const origins = h.ct.permissionOrigins.bind(h.ct);
            const apply = vi.spyOn(h.ct, 'applyPermissions');
            vi.spyOn(h.ct, 'permissionOrigins').mockImplementation(async (personId) => (apply.mock.calls.length === 0 ? origins(personId) : []));
            const setPassword = vi.spyOn(h.ct, 'setPersonPassword');
            await w.find<HTMLInputElement>(USE).setValue(true);
            await settle();
            const submit = click(w, TEXT.serviceSubmit);
            await vi.advanceTimersByTimeAsync(8000);
            await submit;
            expect(w.text()).toContain('noch nicht wirksam');
            expect(w.text()).toContain('Die Rechte, die der Assistent „Vera Victim“ (Login vera) gerade gegeben hat, bleiben bei dieser Person');
            expect(setPassword).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });

    it('the notice is not shown when nothing was granted (refused rights before the grant)', async () => {
        const { w } = await resumeWithPlanted({ statusSecurityLevels: { 1: 2 } });
        await w.find<HTMLInputElement>(USE).setValue(true);
        await settle();
        await click(w, TEXT.serviceSubmit);
        expect(w.text()).not.toContain('gerade gegeben hat');
    });

    it('a stored person with our login is reused without asking', async () => {
        const { h, w } = await resumeWithPlanted({ persons: [{ ...VERA, cmsUserId: 'ctpassstore-api-4' }] });
        expect(w.find(USE).exists()).toBe(false);
        expect(w.text()).toContain(`Bleibt: Person ${VICTIM}`);
        await click(w, TEXT.serviceSubmit);
        expect(h.fakeCt.passwordsSet()).toEqual([VICTIM]);
    });
});

describe('page 7: OAuth client', () => {
    it('creates the client and grants the login right for it to every role of both groups', async () => {
        const h = await start(FULL);
        const create = vi.spyOn(h.ct, 'createOAuthClient');
        await passOAuth(h.wrapper);
        expect(heading(h.wrapper)).toBe('Schritt 8 von 10: Verbinden');
        expect(create).toHaveBeenCalledWith(expect.stringMatching(/^CtPassStore \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/), 'https://ct.example/ccm/ctpassstore/auth/callback');
        const name = create.mock.calls[0]![0];
        const client = await create.mock.results[0]!.value as { id: number; identifier: string };
        const access = await storedAccess(h);
        for (const groupId of [access.groups.users!.groupId, access.groups.admins!.groupId]) {
            for (const role of await h.fakeCt.groupRoles(groupId)) expect((await directRights(h, 'group_role', role.id)).get(LOGIN_AUTH_ID)).toEqual([client.id]);
        }
        expect(h.wrapper.findAll('.cps-setup__created li').map((li) => li.text())).toContainEqual(expect.stringContaining(`„${name}“ (ID ${client.identifier})`));
    });

    it('a leftover client of that name does not stop the setup: the new one gets the next free name and the leftover stays', async () => {
        vi.setSystemTime(new Date(2026, 10, 15, 9, 5));
        try {
            const h = await start({ ...FULL, oauthClients: [{ id: 3, identifier: 'left-over', name: 'CtPassStore 2026-11-15 09:05' }] });
            const create = vi.spyOn(h.ct, 'createOAuthClient');
            const remove = vi.spyOn(h.ct, 'deleteOAuthClient');
            await passOAuth(h.wrapper);
            expect(heading(h.wrapper)).toBe('Schritt 8 von 10: Verbinden');
            expect(create.mock.calls.map((c) => c[0])).toEqual(['CtPassStore 2026-11-15 09:05', 'CtPassStore 2026-11-15 09:05 (2)']);
            expect(remove).not.toHaveBeenCalled();
            expect(h.wrapper.findAll('.cps-setup__created li').map((li) => li.text())).toContainEqual(expect.stringContaining('„CtPassStore 2026-11-15 09:05 (2)“'));
        } finally {
            vi.useRealTimers();
        }
    });

    it('refuses an instance address that isn’t https and creates nothing', async () => {
        const h = await start({ ...FULL, ctBaseUrl: 'http://ct.example' });
        const create = vi.spyOn(h.ct, 'createOAuthClient');
        await passServiceUser(h.wrapper);
        await click(h.wrapper, TEXT.oauthCreate);
        expect(h.wrapper.text()).toContain('ChurchTools läuft hier nicht unter einer https://-Adresse.');
        expect(create).not.toHaveBeenCalled();
        expect(heading(h.wrapper)).toBe('Schritt 7 von 10: OAuth-Client');
    });
});

describe('page 8: connect', () => {
    it('steps 8–10 show the typed backend host before anything is sent there (threat model #64)', async () => {
        const h = await start(FULL);
        const record = recordSetup(h);
        await passOAuth(h.wrapper);
        expect(heading(h.wrapper)).toBe('Schritt 8 von 10: Verbinden');
        const target = () => h.wrapper.find('.cps-setup__target');
        expect(record.bodies).toEqual([]);
        expect(target().text()).toBe('Die Einrichtung verbindet sich mit dem Backend auf pw.example');
        expect(target().find('strong').text()).toBe('pw.example');
        await click(h.wrapper, TEXT.connect);
        await confirmCron(h.wrapper);
        expect(heading(h.wrapper)).toBe('Schritt 9 von 10: Bindungsprüfung');
        expect(target().find('strong').text()).toBe('pw.example');
        await click(h.wrapper, TEXT.bindingLogin);
        expect(heading(h.wrapper)).toBe('Schritt 10 von 10: Fertig');
        expect(target().find('strong').text()).toBe('pw.example');
    });

    it('earlier steps don’t show it', async () => {
        const h = await start(FULL);
        await passBackend(h.wrapper);
        expect(h.wrapper.find('.cps-setup__target').exists()).toBe(false);
    });

    it('writes settings without backendUrl and access with groups and serviceUser before POST /v1/setup', async () => {
        const h = await start(FULL);
        await passOAuth(h.wrapper);
        const seen: { settings?: Record<string, unknown>; access?: Awaited<ReturnType<typeof storedAccess>> } = {};
        const real = h.fakeBackend.postSetup;
        const post = vi.spyOn(h.fakeBackend, 'postSetup').mockImplementation(async (body) => {
            seen.settings = await storedSettings(h);
            seen.access = await storedAccess(h);
            return real(body);
        });
        await click(h.wrapper, TEXT.connect);
        expect(post).toHaveBeenCalledOnce();
        const body = post.mock.calls[0]![0];
        expect(Object.keys(seen.settings!).sort()).toEqual(SETTINGS_KEYS);
        expect(seen.settings).toEqual({ schema: 2, revision: 1, requirePasswordForPasswordChange: true, allowCustomPassword: false, passwordLength: 12, oauthClientId: body.oauthClientId });
        expect(seen.access!.serviceUser!.createdBySetup).toBe(true);
        expect(Object.keys(seen.access!.groups).sort()).toEqual(['admins', 'users']);
        expect(body).toEqual({ serviceLogin: 'ctpassstore-api', servicePassword: PASSWORD_1, oauthClientId: body.oauthClientId, oauthClientSecret: expect.stringMatching(/^fake-secret-/) });
    });

    it('422 lists the failed tests; the retry sends the same values', async () => {
        const h = await start(FULL);
        await passOAuth(h.wrapper);
        const record = recordSetup(h);
        const problem = Object.assign(new BackendProblem('setup-check-failed', 422), {
            tests: [
                { name: 'Instance address', status: 'ok', message: 'ok' },
                { name: 'Service user login', status: 'fail', message: 'ChurchTools asks this person for a second factor.' },
            ],
        });
        const real = vi.mocked(h.fakeBackend.postSetup).getMockImplementation()!;
        vi.mocked(h.fakeBackend.postSetup).mockImplementationOnce(async (body) => {
            record.bodies.push({ ...body });
            throw problem;
        });
        await click(h.wrapper, TEXT.connect);
        expect(heading(h.wrapper)).toBe('Schritt 8 von 10: Verbinden');
        expect(h.wrapper.text()).toContain('Diese Prüfungen des Backends sind fehlgeschlagen.');
        const failed = h.wrapper.findAll('.cps-setup__failed li').map((li) => li.text());
        expect(failed).toEqual([expect.stringContaining('Service user login')]);
        expect(failed[0]).toContain('second factor');
        vi.mocked(h.fakeBackend.postSetup).mockImplementation(real);
        await click(h.wrapper, TEXT.retry);
        expect(record.bodies).toHaveLength(2);
        expect(record.bodies[1]).toEqual(record.bodies[0]);
        expect(record.answers).toHaveLength(1);
    });

    it('another problem shows the backend’s own text under „Details“, gone with the retry', async () => {
        const h = await start(FULL);
        await passOAuth(h.wrapper);
        recordSetup(h);
        const problem = Object.assign(new BackendProblem('upstream-invalid', 502), { detail: 'ChurchTools answered <i>something</i>.' });
        vi.mocked(h.fakeBackend.postSetup).mockRejectedValueOnce(problem);
        await click(h.wrapper, TEXT.connect);
        expect(h.wrapper.text()).toContain('Das hat nicht geklappt:');
        expect(h.wrapper.find('details p').text()).toBe('ChurchTools answered <i>something</i>.');
        vi.mocked(h.fakeBackend.postSetup).mockRejectedValueOnce(new BackendProblem('internal-error', 500));
        await click(h.wrapper, TEXT.retry);
        expect(h.wrapper.text()).toContain('Das hat nicht geklappt:');
        expect(h.wrapper.find('details').exists()).toBe(false);
        // Only the backend's own problem is shown, not whatever else carries a `detail`.
        vi.mocked(h.fakeBackend.postSetup).mockRejectedValueOnce(Object.assign(new Error('x'), { detail: 'not from the backend' }));
        await click(h.wrapper, TEXT.retry);
        expect(h.wrapper.text()).toContain('Das hat nicht geklappt:');
        expect(h.wrapper.find('details').exists()).toBe(false);
        expect(h.wrapper.text()).not.toContain('not from the backend');
        await click(h.wrapper, TEXT.retry);
        expect(h.wrapper.text()).toContain(TEXT.cronOnce);
    });

    it('shows the web-cron address with the token once; it is gone after leaving the page', async () => {
        const h = await start(FULL);
        await passOAuth(h.wrapper);
        const record = recordSetup(h);
        await click(h.wrapper, TEXT.connect);
        const token = record.answers[0]!.cleanupToken;
        expect(h.wrapper.text()).toContain(TEXT.cronOnce);
        const fields = h.wrapper.findAll<HTMLInputElement>('.cps-setup__cron input').map((i) => i.element.value);
        expect(fields).toEqual(['https://pw.example/v1/cleanup?apply=1', `Bearer ${token}`]);
        expect(h.wrapper.find('.cps-setup__cron button[aria-label="Token kopieren"]').exists()).toBe(true);
        await confirmCron(h.wrapper);
        expect(heading(h.wrapper)).toBe('Schritt 9 von 10: Bindungsprüfung');
        expect(h.wrapper.html()).not.toContain(token);
        await click(h.wrapper, TEXT.bindingLogin);
        expect(h.wrapper.html()).not.toContain(token);
    });

    it('„Weiter“ needs the confirmation that the token is saved or not needed', async () => {
        const h = await start(FULL);
        await passOAuth(h.wrapper);
        const record = recordSetup(h);
        await click(h.wrapper, TEXT.connect);
        expect(h.wrapper.find('.cps-setup__cron-confirm').text()).toBe('Ich habe den Token gespeichert oder brauche keinen Web-Cron.');
        expect(button(h.wrapper, TEXT.next)!.element.disabled).toBe(true);
        await click(h.wrapper, TEXT.next);
        expect(h.wrapper.html()).toContain('Schritt 8 von 10');
        expect(h.wrapper.findAll<HTMLInputElement>('.cps-setup__cron input').some((i) => i.element.value.includes(record.answers[0]!.cleanupToken))).toBe(true);
        await confirmCron(h.wrapper);
        expect(heading(h.wrapper)).toBe('Schritt 9 von 10: Bindungsprüfung');
    });

    it('a network error is retried; 409 on the retry: the binding login decides, and it was ours', async () => {
        const h = await start(FULL);
        await passOAuth(h.wrapper);
        // The backend did the setup, but its answer got lost.
        h.fakeBackend.breakNext('unreachable', { afterWrite: true });
        await click(h.wrapper, TEXT.connect);
        expect(h.wrapper.text()).toContain('Das Backend hat nicht geantwortet.');
        await click(h.wrapper, TEXT.retry);
        expect(heading(h.wrapper)).toBe('Schritt 9 von 10: Bindungsprüfung');
        await click(h.wrapper, TEXT.bindingLogin);
        expect(heading(h.wrapper)).toBe('Schritt 10 von 10: Fertig');
        await click(h.wrapper, TEXT.finish);
        // The 201 with the cron token never arrived: the operator sets CLEANUP_TOKEN by hand, the guide says how.
        expect(h.wrapper.text()).toContain(TEXT.cronMissed);
        const guide = h.wrapper.find('.cps-cron-missed a');
        expect(guide.attributes()).toMatchObject({
            href: 'https://github.com/wirsindcgks/ct-pass-store/blob/extension-v0.1.0/backend/docs/operations.md#web-cron-no-server-cron',
            target: '_blank',
            rel: 'noopener noreferrer',
        });
    });

    it('after a 201 the done page says nothing about a missed web-cron address', async () => {
        const h = await start(FULL);
        await passBinding(h.wrapper);
        await click(h.wrapper, TEXT.finish);
        expect(h.wrapper.text()).toContain('CtPassStore ist eingerichtet.');
        expect(h.wrapper.text()).not.toContain(TEXT.cronMissed);
    });
});

describe('page 9: binding check', () => {
    it('a mismatching answer shows the „someone else“ text, logs nobody in and never writes backendUrl', async () => {
        const h = await start(FULL);
        await passOAuth(h.wrapper);
        const real = h.fakeBackend.postSetup;
        vi.spyOn(h.fakeBackend, 'postSetup').mockImplementation(async (body) => ({ ...(await real(body)), instanceUrl: 'https://other.example' }));
        await click(h.wrapper, TEXT.connect);
        await confirmCron(h.wrapper);
        expect(heading(h.wrapper)).toBe('Schritt 9 von 10: Bindungsprüfung');
        expect(h.wrapper.text()).toContain(TEXT.someoneElse);
        expect(button(h.wrapper, TEXT.bindingLogin)).toBeUndefined();
        expect(h.popups).toEqual([]);
        expect((await storedSettings(h))!.backendUrl).toBeUndefined();
    });

    it('a login without admin shows the „someone else“ text; starting over at step 2 makes a new client and password', async () => {
        const h = await start({ ...FULL, admin: false });
        const record = recordSetup(h);
        const remove = vi.spyOn(h.ct, 'deleteOAuthClient');
        await passConnect(h.wrapper);
        await click(h.wrapper, TEXT.bindingLogin);
        expect(h.wrapper.text()).toContain(TEXT.someoneElse);
        expect((await storedSettings(h))!.backendUrl).toBeUndefined();
        await click(h.wrapper, TEXT.restart);
        expect(heading(h.wrapper)).toBe('Schritt 2 von 10: Backend');
        // The secrets went to a backend that isn't ours: that client is deleted.
        expect(remove).toHaveBeenCalledWith(record.bodies[0]!.oauthClientId);
    });

    it('the popup login is bound to the wizard’s backend, client and person and expects admin', async () => {
        const h = await start(FULL);
        const record = recordSetup(h);
        const bind = vi.spyOn(h.auth, 'bindPerson');
        const configure = vi.spyOn(h.auth, 'configure');
        const login = vi.spyOn(h.auth, 'loginInPopup');
        await passBinding(h.wrapper);
        expect(configure).toHaveBeenCalledWith({ backendUrl: BACKEND_URL, clientId: record.bodies[0]!.oauthClientId });
        expect(bind).toHaveBeenCalledWith(ME);
        // Without the bound person the check would fail closed: bound before the popup opens.
        expect(login).toHaveBeenCalledOnce();
        expect(bind.mock.invocationCallOrder.at(-1)!).toBeLessThan(login.mock.invocationCallOrder[0]!);
        expect(configure.mock.invocationCallOrder.at(-1)!).toBeLessThan(login.mock.invocationCallOrder[0]!);
        expect(new URL(h.popups[0]!).searchParams.get('client_id')).toBe(record.bodies[0]!.oauthClientId);
        expect(heading(h.wrapper)).toBe('Schritt 10 von 10: Fertig');
    });

    it('a blocked popup says so and can be retried', async () => {
        const h = await start({ ...FULL, popupLogin: false });
        await passConnect(h.wrapper);
        await click(h.wrapper, TEXT.bindingLogin);
        expect(h.wrapper.text()).toContain('Der Browser hat das Anmeldefenster blockiert.');
        expect(h.wrapper.text()).not.toContain(TEXT.someoneElse);
        expect(button(h.wrapper, TEXT.bindingLogin)).toBeDefined();
    });
});

describe('page 9: binding check, more', () => {
    it('a 201 naming another client shows the „someone else“ text', async () => {
        const h = await start(FULL);
        await passOAuth(h.wrapper);
        const real = h.fakeBackend.postSetup;
        vi.spyOn(h.fakeBackend, 'postSetup').mockImplementation(async (body) => ({ ...(await real(body)), oauthClientId: 'another-client' }));
        await click(h.wrapper, TEXT.connect);
        await confirmCron(h.wrapper);
        expect(h.wrapper.text()).toContain(TEXT.someoneElse);
        expect(h.popups).toEqual([]);
    });

    it('409, then a refused login: „someone else“, no backendUrl', async () => {
        const h = await start(FULL);
        await passOAuth(h.wrapper);
        h.fakeBackend.breakNext('unreachable', { afterWrite: true });
        await click(h.wrapper, TEXT.connect);
        await click(h.wrapper, TEXT.retry);
        expect(heading(h.wrapper)).toBe('Schritt 9 von 10: Bindungsprüfung');
        h.fakeBackend.failNext('oauth-code-invalid', 400);
        await click(h.wrapper, TEXT.bindingLogin);
        expect(h.wrapper.text()).toContain(TEXT.someoneElse);
        expect((await storedSettings(h))!.backendUrl).toBeUndefined();
    });

    it('starting over after „someone else“ gives the app its own (none) login configuration back', async () => {
        const h = await start({ ...FULL, admin: false });
        await passConnect(h.wrapper);
        await click(h.wrapper, TEXT.bindingLogin);
        expect(h.auth.scope()).not.toBeNull();
        await click(h.wrapper, TEXT.restart);
        // A fresh instance had no backend configured: a login elsewhere can't send a code to that backend.
        expect(h.auth.scope()).toBeNull();
        expect(h.auth.token()).toBeNull();
    });

    it('closing the wizard before step 10 undoes the binding login’s configuration', async () => {
        const h = await start(FULL);
        await passBinding(h.wrapper);
        expect(h.auth.scope()).not.toBeNull();
        h.wrapper.unmount();
        expect(h.auth.scope()).toBeNull();
    });
});

describe('page 10: done', () => {
    it('another tab changed the client meanwhile: backendUrl isn’t written', async () => {
        const h = await start(FULL);
        await passBinding(h.wrapper);
        const [value] = await h.fakeCt.values(7, 11);
        await h.fakeCt.updateValue(7, 11, value!.id, JSON.stringify({ ...(JSON.parse(value!.value) as object), oauthClientId: 'other-tab', revision: 2 }));
        await click(h.wrapper, TEXT.finish);
        expect(h.wrapper.text()).toContain('Der gespeicherte Wert „settings“ wurde inzwischen geändert');
        expect((await storedSettings(h))!.backendUrl).toBeUndefined();
        // Not in use: whoever gives up here may remove them.
        expect(h.wrapper.find('.cps-setup__created').text()).toContain('von Hand entfernen');
    });

    it('writes backendUrl last, shows the self-test and drops the secrets', async () => {
        const reloadPage = vi.fn();
        const h = await start({ ...FULL, reloadPage });
        const record = recordSetup(h);
        await passBinding(h.wrapper);
        expect((await storedSettings(h))!.backendUrl).toBeUndefined();
        const writesBefore = h.writes.length;
        await click(h.wrapper, TEXT.finish);
        const settings = (await storedSettings(h))!;
        expect(settings).toEqual({ schema: 2, revision: 2, requirePasswordForPasswordChange: true, allowCustomPassword: false, passwordLength: 12, oauthClientId: record.bodies[0]!.oauthClientId, backendUrl: BACKEND_URL });
        // One write, the last one: settings with backendUrl.
        expect(h.writes.slice(writesBefore)).toHaveLength(1);
        expect(JSON.parse(h.writes.at(-1)!.value)).toMatchObject({ backendUrl: BACKEND_URL });
        expect(h.selfTests).toEqual([undefined]);
        expect(h.wrapper.text()).toContain('CtPassStore ist eingerichtet.');
        expect(h.wrapper.findAll('.cps-setup__created li').length).toBeGreaterThan(0);
        // Now a running installation needs them.
        expect(h.wrapper.find('.cps-setup__created').text()).toContain('CtPassStore braucht diese Objekte. Lösch sie nicht.');
        expect(h.wrapper.find('.cps-setup__created').text()).not.toContain('von Hand entfernen');
        for (const secret of [PASSWORD_1, record.bodies[0]!.oauthClientSecret, record.answers[0]!.cleanupToken]) expect(h.wrapper.html()).not.toContain(secret);
        await click(h.wrapper, 'Zur Erweiterung');
        expect(reloadPage).toHaveBeenCalledOnce();
    });
});

/** A fresh setup through page 10; returns the OAuth secret and the service password the backend got, and the storage `Auth` used. */
async function runToDone(): Promise<{ secret: string; password: string; authStorage: Harness['authStorage'] }> {
    const h = await start(FULL);
    const record = recordSetup(h);
    await passBinding(h.wrapper);
    await click(h.wrapper, TEXT.finish);
    expect(h.wrapper.text()).toContain('CtPassStore ist eingerichtet.');
    const { oauthClientSecret: secret, servicePassword: password } = record.bodies[0]!;
    expect(secret).toMatch(/^fake-secret-/);
    expect(password).toBe(PASSWORD_1);
    return { secret, password, authStorage: h.authStorage };
}

describe('resuming and secrets', () => {
    it('resumes after reload: a new OAuth client and a new password, never the stale values', async () => {
        const spy = spyStorage();
        try {
            const h = await start({ ...FULL, setupLogin: { serviceLogin: 'ctpassstore-api', servicePassword: PASSWORD_2 } });
            const record = recordSetup(h);
            const remove = vi.spyOn(h.ct, 'deleteOAuthClient');
            await passOAuth(h.wrapper);
            // The POST never reaches the backend; settings already hold the first client.
            h.fakeBackend.breakNext('unreachable');
            await click(h.wrapper, TEXT.connect);
            const first = record.bodies[0]!;
            expect((await storedSettings(h))!.oauthClientId).toBe(first.oauthClientId);

            const w = await h.remount();
            await passBackend(w);
            expect(heading(w)).toBe('Schritt 6 von 10: Dienstnutzer');
            await click(w, TEXT.serviceSubmit);
            expect(remove).not.toHaveBeenCalled();
            await click(w, TEXT.oauthCreate);
            // Spec 5 rule 2: the old client (its secret is lost) is deleted before the new one is created.
            expect(remove).toHaveBeenCalledWith(first.oauthClientId);
            await click(w, TEXT.connect);
            const second = record.bodies.at(-1)!;
            expect(second.servicePassword).toBe(PASSWORD_2);
            expect(second.oauthClientId).not.toBe(first.oauthClientId);
            expect(second.oauthClientSecret).not.toBe(first.oauthClientSecret);
            expect(record.answers).toHaveLength(1);
            expect(await serviceUsers(h)).toHaveLength(1);
            // Both attempts' secrets and passwords, the lost first ones too.
            expectNoSecretLeak(spy, { secrets: record.bodies.flatMap((b) => [b.oauthClientSecret, b.servicePassword]), authStorage: h.authStorage });
        } finally {
            spy.restore();
        }
    });

    it('no secret reaches sessionStorage, localStorage, the console or ChurchTools', async () => {
        const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m));
        const stored = vi.spyOn(Storage.prototype, 'setItem');
        const h = await start(FULL);
        const record = recordSetup(h);
        await passBinding(h.wrapper);
        await click(h.wrapper, TEXT.finish);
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
    });
    it('a full run writes no browser storage and logs no secret', async () => {
        const spy = spyStorage();
        try {
            const { secret, password, authStorage } = await runToDone();
            expectNoSecretLeak(spy, { secrets: [secret, password], authStorage });
        } finally {
            spy.restore();
        }
    });
});

describe('reconnect', () => {
    const SERVICE = 5;
    const O1: Permissions = {
        ...permissions({ operator: true }),
        'view custom category': [11, 12, ENCRYPTION_ID, STORE_ID],
        'view custom data': [11, 12, ENCRYPTION_ID, STORE_ID],
        'create custom data': [11, 12, ENCRYPTION_ID, STORE_ID],
        'edit custom data': [11, 12, ENCRYPTION_ID, STORE_ID],
        'delete custom data': [11, 12, ENCRYPTION_ID, STORE_ID],
    };
    const RECONNECT: HarnessOptions = {
        path: '/settings/setup',
        operator: true,
        permissions: O1,
        backendUnconfigured: true,
        popupLogin: true,
        categories: ['settings', 'access', 'encryptionSettings', 'passwordStore'],
        publicKey: 'EXISTING',
        access: { ...ACCESS, serviceUser: { personId: SERVICE, createdBySetup: true } },
        persons: [{ id: SERVICE, firstName: 'CtPassStore', lastName: 'API', cmsUserId: 'ctpassstore-api', statusId: 1 }],
        groups: [
            { id: 40, name: 'CtPassStore Nutzer', memberIds: [] },
            { id: 41, name: 'CtPassStore Admins', memberIds: [ME] },
        ],
        groupRoles: [
            { id: 400, groupId: 40, isDefault: true },
            { id: 410, groupId: 41, isDefault: true },
        ],
        setupLogin: { serviceLogin: 'ctpassstore-api', servicePassword: PASSWORD_1 },
    };

    it('a stored service user the wizard didn’t create is named and not reused without confirmation', async () => {
        const h = await start({ ...RECONNECT, persons: [{ id: SERVICE, firstName: 'Vera', lastName: 'Victim', cmsUserId: 'vera', statusId: 1 }] });
        await passBackend(h.wrapper);
        expect(heading(h.wrapper)).toBe('Schritt 3 von 7: Dienstnutzer');
        expect(h.wrapper.find('.cps-setup__stored-user').text()).toContain('vera');
        expect(h.wrapper.find<HTMLInputElement>('input[type="radio"][value="new"]').element.checked).toBe(true);
        expect(h.wrapper.find('#cps-setup-service-status').exists()).toBe(true);
        expect(h.fakeCt.passwordsSet()).toEqual([]);
        expect(await h.fakeCt.domainPermissions('person', SERVICE)).toEqual([]);
    });

    /** The stored settings value as stored (text), to tell „untouched“ from „rewritten with the same content“. */
    const settingsText = async (h: Harness): Promise<string> => (await h.fakeCt.values(7, 11)).map((v) => v.value).join('|');

    it('the last write was stored but its answer got lost: the retry finishes and deletes the replaced client', async () => {
        const h = await start(RECONNECT);
        const remove = vi.spyOn(h.ct, 'deleteOAuthClient').mockResolvedValue(undefined);
        await passBackend(h.wrapper);
        await click(h.wrapper, TEXT.serviceSubmit);
        await click(h.wrapper, TEXT.oauthCreate);
        await click(h.wrapper, TEXT.connect);
        await confirmCron(h.wrapper);
        await click(h.wrapper, TEXT.bindingLogin);
        const update = h.ct.updateValue;
        vi.spyOn(h.ct, 'updateValue').mockImplementationOnce(async (...args) => {
            await update(...args);
            throw new CtHttpError(504, 'timeout');
        });
        await click(h.wrapper, TEXT.finish);
        expect(h.wrapper.text()).toContain('Das hat nicht geklappt');
        const writes = h.writes.length;
        await click(h.wrapper, TEXT.finish);
        expect(h.wrapper.text()).toContain('CtPassStore ist eingerichtet.');
        expect(h.writes).toHaveLength(writes);
        expect(remove).toHaveBeenCalledWith('oauth-client-1');
        expect(h.wrapper.find('.cps-setup__created').text()).toContain('CtPassStore braucht diese Objekte. Lösch sie nicht.');
    });

    it('runs steps 2 and 6–10 with its own counter; settings stay untouched until step 10 writes client and address together', async () => {
        const h = await start(RECONNECT);
        const record = recordSetup(h);
        const before = await settingsText(h);
        const writesAtDelete: number[] = [];
        const remove = vi.spyOn(h.ct, 'deleteOAuthClient').mockImplementation(async () => void writesAtDelete.push(h.writes.length));
        expect(heading(h.wrapper)).toBe('Schritt 2 von 7: Backend');
        expect(h.wrapper.text()).toContain('Lösche zuerst config/credentials.php auf dem Server (per SFTP oder FTPS)');
        // A reload between steps 8 and 10 finds the backend set up already: the guide says to delete the file again.
        expect(h.wrapper.text()).toContain('auch wenn du eine abgebrochene Neuverbindung wiederholst');
        await passBackend(h.wrapper);
        expect(heading(h.wrapper)).toBe('Schritt 3 von 7: Dienstnutzer');
        expect(h.wrapper.find('#cps-setup-service-status').exists()).toBe(false);
        await click(h.wrapper, TEXT.serviceSubmit);
        expect(h.fakeCt.passwordsSet()).toEqual([SERVICE]);
        expect(heading(h.wrapper)).toBe('Schritt 4 von 7: OAuth-Client');
        await click(h.wrapper, TEXT.oauthCreate);
        await click(h.wrapper, TEXT.connect);
        expect(record.bodies[0]).toMatchObject({ serviceLogin: 'ctpassstore-api', servicePassword: PASSWORD_1 });
        // Wizard spec 6 item 2: the running installation's settings stay as they are until step 10 (same text, same revision).
        expect(await settingsText(h)).toBe(before);
        await confirmCron(h.wrapper);
        expect(heading(h.wrapper)).toBe('Schritt 6 von 7: Bindungsprüfung');
        await click(h.wrapper, TEXT.bindingLogin);
        expect(heading(h.wrapper)).toBe('Schritt 7 von 7: Fertig');
        expect(await settingsText(h)).toBe(before);
        // Settings still name the old client: it stays until they don't.
        expect(remove).not.toHaveBeenCalled();
        const writes = h.writes.length;
        await click(h.wrapper, TEXT.finish);
        expect(h.writes.slice(writes)).toHaveLength(1);
        expect(await storedSettings(h)).toEqual({ ...SETTINGS, revision: SETTINGS.revision + 1, backendUrl: BACKEND_URL, oauthClientId: record.bodies[0]!.oauthClientId });
        expect(remove).toHaveBeenCalledWith('oauth-client-1');
        expect(writesAtDelete).toEqual([writes + 1]);
        expect(h.wrapper.find('.cps-setup__created').text()).toContain('CtPassStore braucht diese Objekte. Lösch sie nicht.');
        expect(await serviceUsers(h)).toEqual([SERVICE]);
    });

    it('a failed binding check in reconnect keeps the old client and leaves settings untouched', async () => {
        const h = await start({ ...RECONNECT, admin: false });
        const before = await settingsText(h);
        const remove = vi.spyOn(h.ct, 'deleteOAuthClient');
        await passBackend(h.wrapper);
        await click(h.wrapper, TEXT.serviceSubmit);
        await click(h.wrapper, TEXT.oauthCreate);
        await click(h.wrapper, TEXT.connect);
        await confirmCron(h.wrapper);
        await click(h.wrapper, TEXT.bindingLogin);
        expect(h.wrapper.text()).toContain(TEXT.someoneElse);
        expect(remove).not.toHaveBeenCalledWith('oauth-client-1');
        expect(await settingsText(h)).toBe(before);
    });

    /** The backend moved (wizard spec 6): another address than `settings.backendUrl`. */
    const MOVED_URL = 'https://pw-moved.example';
    const MANAGE = 'Passwörter verwalten';
    /** The sidebar's entries: what the app state shows (admin: „Passwörter verwalten“). */
    const nav = (h: Harness): string => h.wrapper.find('.ceu-frame__nav').text();

    async function reconnectToBinding(h: Harness, url: string): Promise<void> {
        await typeUrl(h.wrapper, url);
        await click(h.wrapper, TEXT.check);
        await click(h.wrapper, TEXT.serviceSubmit);
        await click(h.wrapper, TEXT.oauthCreate);
        await click(h.wrapper, TEXT.connect);
        await confirmCron(h.wrapper);
    }

    it('the old client still exists (kept until after the binding check): the new one is created under another name and the run finishes', async () => {
        vi.setSystemTime(new Date(2026, 10, 15, 9, 5));
        try {
            const h = await start({ ...RECONNECT, oauthClients: [{ id: 3, identifier: 'oauth-client-1', name: 'CtPassStore 2026-11-15 09:05' }, { id: 4, identifier: 'older', name: 'CtPassStore' }] });
            await reconnectToBinding(h, MOVED_URL);
            expect(heading(h.wrapper)).toBe('Schritt 6 von 7: Bindungsprüfung');
            await click(h.wrapper, TEXT.bindingLogin);
            expect(heading(h.wrapper)).toBe('Schritt 7 von 7: Fertig');
        } finally {
            vi.useRealTimers();
        }
    });

    it('a new backend address: the binding login doesn’t replace the wizard by a state page; step 10 writes the new address', async () => {
        const h = await start(RECONNECT);
        const record = recordSetup(h);
        const before = await settingsText(h);
        await reconnectToBinding(h, MOVED_URL);
        expect(heading(h.wrapper)).toBe('Schritt 6 von 7: Bindungsprüfung');
        await click(h.wrapper, TEXT.bindingLogin);
        expect(heading(h.wrapper)).toBe('Schritt 7 von 7: Fertig');
        expect(nav(h)).toContain(MANAGE);
        expect(await settingsText(h)).toBe(before);
        await click(h.wrapper, TEXT.finish);
        expect(await storedSettings(h)).toEqual({ ...SETTINGS, revision: SETTINGS.revision + 1, backendUrl: MOVED_URL, oauthClientId: record.bodies[0]!.oauthClientId });
    });

    it('a new backend address: until step 10 the app keeps its own login state, not the wizard’s login', async () => {
        // The configured backend answered a non-admin login; the wizard's login at the new address answers admin.
        const h = await start({ ...RECONNECT, startupAdmin: false });
        await reconnectToBinding(h, MOVED_URL);
        await click(h.wrapper, TEXT.bindingLogin);
        expect(heading(h.wrapper)).toBe('Schritt 7 von 7: Fertig');
        // Display only, but it follows the configured backend's login: still the startup's role.
        expect(nav(h)).not.toContain(MANAGE);
        await click(h.wrapper, TEXT.finish);
        // Step 10 wrote settings: they name the wizard's backend and client, so its login is the app's now.
        expect(heading(h.wrapper)).toBe('Schritt 7 von 7: Fertig');
        expect(nav(h)).toContain(MANAGE);
    });

    it('a new backend address: after step 10 the other pages of the same tab talk to the new address and client', async () => {
        // No request body (a secondary password, a ChurchTools password) may still go to the old server.
        const h = await start(RECONNECT);
        const record = recordSetup(h);
        await reconnectToBinding(h, MOVED_URL);
        await click(h.wrapper, TEXT.bindingLogin);
        await click(h.wrapper, TEXT.finish);
        const used = h.backendUrls.length;
        await h.router.push('/settings');
        await settle();
        await h.router.push('/settings/backend');
        await settle();
        expect(h.wrapper.text()).toContain(MOVED_URL);
        expect(h.wrapper.text()).not.toContain(SETTINGS.backendUrl);
        await h.router.push('/');
        await settle();
        const after = h.backendUrls.slice(used);
        expect(after.length).toBeGreaterThan(0);
        expect(new Set(after)).toEqual(new Set([MOVED_URL]));
        // The rights check on „Zugriff“ looks up the new client, not the replaced one.
        const lookup = vi.spyOn(h.ct, 'oauthClientNumericId');
        await h.router.push('/settings/access');
        await settle();
        expect(lookup).toHaveBeenCalledWith(record.bodies[0]!.oauthClientId);
        expect(lookup).not.toHaveBeenCalledWith(SETTINGS.oauthClientId);
    });

    it('a new backend address: leaving while step 10 saves still gives the app the new address and client', async () => {
        const h = await start(RECONNECT);
        const record = recordSetup(h);
        await reconnectToBinding(h, MOVED_URL);
        await click(h.wrapper, TEXT.bindingLogin);
        const save = h.store.saveSettings.bind(h.store);
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        vi.spyOn(h.store, 'saveSettings').mockImplementationOnce(async (...args) => {
            await gate;
            return save(...args);
        });
        const configure = vi.spyOn(h.auth, 'configure');
        await click(h.wrapper, TEXT.finish);
        await h.router.push('/settings');
        await settle();
        const used = h.backendUrls.length;
        release();
        await settle();
        expect(await storedSettings(h)).toMatchObject({ backendUrl: MOVED_URL, oauthClientId: record.bodies[0]!.oauthClientId });
        // Auth follows what was written (the wizard's token went when it was left: a new login goes to the new backend).
        expect(configure.mock.calls.at(-1)).toEqual([{ backendUrl: MOVED_URL, clientId: record.bodies[0]!.oauthClientId }]);
        await h.router.push('/settings/backend');
        await settle();
        expect(h.backendUrls.slice(used).every((url) => url === MOVED_URL)).toBe(true);
        expect(h.wrapper.text()).not.toContain(SETTINGS.backendUrl);
    });

    it('a new backend address, refused binding: starting over keeps the wizard (step 2) and the app’s own login configuration', async () => {
        const h = await start({ ...RECONNECT, admin: false });
        await reconnectToBinding(h, MOVED_URL);
        await click(h.wrapper, TEXT.bindingLogin);
        expect(h.wrapper.text()).toContain(TEXT.someoneElse);
        const configure = vi.spyOn(h.auth, 'configure');
        await click(h.wrapper, TEXT.restart);
        expect(heading(h.wrapper)).toBe('Schritt 2 von 7: Backend');
        expect(configure.mock.calls.at(-1)).toEqual([{ backendUrl: SETTINGS.backendUrl, clientId: SETTINGS.oauthClientId }]);
        expect(h.auth.token()).toBeNull();
    });

    it('a new backend address: leaving before step 10 gives the app its own login configuration back, no state page', async () => {
        const h = await start(RECONNECT);
        await reconnectToBinding(h, MOVED_URL);
        const configure = vi.spyOn(h.auth, 'configure');
        await click(h.wrapper, TEXT.bindingLogin);
        expect(heading(h.wrapper)).toBe('Schritt 7 von 7: Fertig');
        await h.router.push('/settings');
        await settle();
        expect(configure.mock.calls.at(-1)).toEqual([{ backendUrl: SETTINGS.backendUrl, clientId: SETTINGS.oauthClientId }]);
        expect(h.auth.token()).toBeNull();
        // The app's own state stays (admin of the configured backend), not `version-mismatch` from the wizard's login.
        expect(nav(h)).toContain(MANAGE);
        expect(h.wrapper.find('.ceu-frame__content').text()).toContain('Einstellungen');
    });

    it('leaving the wizard before step 10 gives the app its own login configuration back', async () => {
        const h = await start(RECONNECT);
        await passBackend(h.wrapper);
        await click(h.wrapper, TEXT.serviceSubmit);
        await click(h.wrapper, TEXT.oauthCreate);
        await click(h.wrapper, TEXT.connect);
        await confirmCron(h.wrapper);
        const configure = vi.spyOn(h.auth, 'configure');
        await click(h.wrapper, TEXT.bindingLogin);
        expect(heading(h.wrapper)).toBe('Schritt 7 von 7: Fertig');
        await h.router.push('/settings');
        await settle();
        expect(configure.mock.calls.at(-1)).toEqual([{ backendUrl: SETTINGS.backendUrl, clientId: SETTINGS.oauthClientId }]);
        // The wizard's token (of the new backend) is gone.
        expect(h.auth.token()).toBeNull();
    });
});

describe('a failed step says what went wrong (wizard/failure.ts)', () => {
    const add = (h: Harness, category: number, value: unknown) => h.fakeCt.as(ME, permissions({ operator: true })).createValue(7, category, JSON.stringify(value));
    const banner = (w: VueWrapper) => w.findAll('[role="alert"]').map((e) => e.text()).join(' ');

    const CAUSE = '(CtHttpError, HTTP 500)';
    const failure = () => new CtHttpError(500, 'SECRET');
    const expectCause = (w: VueWrapper) => {
        expect(w.text()).toContain(CAUSE);
        expect(w.text()).not.toContain('SECRET');
    };
    const chooseExisting = async (w: VueWrapper, id: string): Promise<void> => {
        const users = w.find('.cps-setup__group--users');
        await users.find<HTMLInputElement>('input[type="radio"][value="existing"]').setValue(true);
        await settle();
        await users.find<HTMLInputElement>('input[inputmode="numeric"]').setValue(id); // triggers `change` too
        await settle();
    };

    // One row per place that shows a failure: how to get there, and what fails there.
    it.each<[string, (h: Harness) => Promise<void>]>([
        ['reading what is set up', async (h) => {
            await passBackend(h.wrapper);
            vi.spyOn(h.store, 'readAccess').mockRejectedValueOnce(failure());
            await click(h.wrapper, TEXT.createCategories);
        }],
        ['generating the key', async (h) => {
            await passCategories(h.wrapper);
            vi.mocked(generateKeyPair).mockRejectedValueOnce(failure());
            await click(h.wrapper, TEXT.generate);
        }],
        ['writing the key', async (h) => {
            await passKeyUntilConfirmed(h.wrapper);
            vi.spyOn(h.ct, 'createValue').mockRejectedValueOnce(failure());
            await click(h.wrapper, TEXT.next);
        }],
        ['the person search', async (h) => {
            await passKey(h.wrapper);
            vi.spyOn(h.ct, 'searchPersons').mockRejectedValueOnce(failure());
            await h.wrapper.find('.cps-setup__group--users input[role="combobox"]').setValue('Mul');
            await new Promise((resolve) => setTimeout(resolve, 300));
            await settle();
        }],
        ['looking up an existing group', async (h) => {
            await passKey(h.wrapper);
            vi.spyOn(h.ct, 'groupDetails').mockRejectedValueOnce(failure());
            await chooseExisting(h.wrapper, '60');
        }],
        ['setting up the groups', async (h) => {
            await passKey(h.wrapper);
            vi.spyOn(h.ct, 'createGroup').mockRejectedValueOnce(failure());
            await click(h.wrapper, TEXT.groupsSubmit);
        }],
        ['reading the statuses for the service user', async (h) => {
            await passKey(h.wrapper);
            // Every read fails: the groups page's rights check reads the statuses first, and goes on without them.
            vi.spyOn(h.ct, 'personMasterdata').mockRejectedValue(failure());
            await click(h.wrapper, TEXT.groupsSubmit);
            expect(heading(h.wrapper)).toBe('Schritt 6 von 10: Dienstnutzer');
        }],
        ['the service user', async (h) => {
            await passGroups(h.wrapper);
            await chooseStatus(h.wrapper);
            vi.spyOn(h.ct, 'createPerson').mockRejectedValueOnce(failure());
            await click(h.wrapper, TEXT.serviceSubmit);
        }],
        ['the OAuth client', async (h) => {
            await passServiceUser(h.wrapper);
            vi.spyOn(h.ct, 'createOAuthClient').mockRejectedValueOnce(failure());
            await click(h.wrapper, TEXT.oauthCreate);
        }],
        ['starting over after a failed binding check', async (h) => {
            await passConnect(h.wrapper);
            h.fakeBackend.failNext('oauth-code-invalid', 400);
            await click(h.wrapper, TEXT.bindingLogin);
            vi.spyOn(h.ct, 'deleteOAuthClient').mockRejectedValueOnce(failure());
            await click(h.wrapper, TEXT.restart);
        }],
        ['the last write', async (h) => {
            await passBinding(h.wrapper);
            vi.spyOn(h.ct, 'updateValue').mockRejectedValueOnce(failure());
            await click(h.wrapper, TEXT.finish);
        }],
    ])('%s: class and status, never the message', async (_, fail) => {
        const h = await start(FULL);
        await fail(h);
        expectCause(h.wrapper);
    });

    it('binding: a rate limit of the backend is no refused login', async () => {
        const h = await start(FULL);
        await passConnect(h.wrapper);
        h.fakeBackend.failNext('too-many-attempts', 429, { retryAfter: 120 });
        await click(h.wrapper, TEXT.bindingLogin);
        expect(banner(h.wrapper)).toBe('Zu viele Versuche. Versuch es in 2 Minuten noch einmal.');
        expect(h.wrapper.text()).not.toContain(TEXT.someoneElse);
        expect((await storedSettings(h))!.backendUrl).toBeUndefined();
        await click(h.wrapper, TEXT.bindingLogin);
        expect(heading(h.wrapper)).toBe('Schritt 10 von 10: Fertig');
    });

    it('backend: a rate limit in front of the backend isn’t called a wrong address', async () => {
        const h = await start({ ...FRESH, getSetup: () => Promise.reject(new UnexpectedResponse(429)) });
        await passBackend(h.wrapper);
        expect(banner(h.wrapper)).toContain('Zu viele Versuche.');
        expect(h.wrapper.text()).not.toContain('antwortet kein CtPassStore-Backend');
    });

    it('connect: several `settings` values stop before the backend is asked, without “try again”', async () => {
        const h = await start(FULL);
        await passOAuth(h.wrapper);
        const record = recordSetup(h);
        await add(h, SETTINGS_ID, SETTINGS);
        await add(h, SETTINGS_ID, { ...SETTINGS, passwordLength: 20 });
        const before = await h.fakeCt.values(7, SETTINGS_ID);
        await click(h.wrapper, TEXT.connect);
        expect(banner(h.wrapper)).toContain('Für „settings“ sind in ChurchTools mehrere Werte gespeichert.');
        expect(banner(h.wrapper)).not.toMatch(/Versuch es/);
        expect(record.bodies).toEqual([]);
        expect(await h.fakeCt.values(7, SETTINGS_ID)).toEqual(before);
    });

    it('connect: `settings` of a newer version stop it', async () => {
        const h = await start(FULL);
        await passOAuth(h.wrapper);
        const record = recordSetup(h);
        await add(h, SETTINGS_ID, { ...SETTINGS, schema: 3 });
        const before = await h.fakeCt.values(7, SETTINGS_ID);
        await click(h.wrapper, TEXT.connect);
        expect(banner(h.wrapper)).toContain('Der gespeicherte Wert „settings“ stammt von einer neueren Version der Erweiterung.');
        expect(record.bodies).toEqual([]);
        expect(await h.fakeCt.values(7, SETTINGS_ID)).toEqual(before);
    });

    it('connect: `access` that names no service user, or can’t be read, stops it', async () => {
        const h = await start(FULL);
        await passOAuth(h.wrapper);
        const record = recordSetup(h);
        const { store } = h;
        const real = await store.readAccess();
        if (real.state !== 'ok') throw new Error('no access');
        const without = { ...real.value };
        delete without.serviceUser;
        const read = vi.spyOn(store, 'readAccess').mockResolvedValueOnce({ ...real, value: without });
        await click(h.wrapper, TEXT.connect);
        expect(banner(h.wrapper)).toContain('In „access“ steht kein Dienstnutzer.');
        read.mockResolvedValueOnce({ state: 'invalid', issues: ['SECRET issue'] });
        await click(h.wrapper, TEXT.connect);
        expect(banner(h.wrapper)).toContain('Der gespeicherte Wert „access“ ist nicht lesbar.');
        expect(h.wrapper.text()).not.toContain('SECRET');
        expect(record.bodies).toEqual([]);
    });

    it('groups: `access` that can’t be read stops it', async () => {
        const h = await start(FULL);
        await passKey(h.wrapper);
        vi.spyOn(h.store, 'readAccess').mockResolvedValue({ state: 'invalid', issues: ['SECRET issue'] });
        await click(h.wrapper, TEXT.groupsSubmit);
        expect(banner(h.wrapper)).toContain('Der gespeicherte Wert „access“ ist nicht lesbar.');
        expect(h.wrapper.text()).not.toContain('SECRET');
    });

    it('service user: `access` that can’t be read stops it', async () => {
        const h = await start(FULL);
        await passGroups(h.wrapper);
        await chooseStatus(h.wrapper);
        vi.spyOn(h.store, 'readAccess').mockResolvedValueOnce({ state: 'invalid', issues: [] });
        await click(h.wrapper, TEXT.serviceSubmit);
        expect(banner(h.wrapper)).toContain('Der gespeicherte Wert „access“ ist nicht lesbar.');
    });

    it('a rate limit and any other error look different, and the server’s message stays out', async () => {
        const h = await start(FULL);
        await passBackend(h.wrapper);
        const categories = vi.spyOn(h.ct, 'permissionDefinitions');
        categories.mockRejectedValueOnce(new CtRateLimitedError(60_000));
        await click(h.wrapper, TEXT.createCategories);
        expect(banner(h.wrapper)).toBe('ChurchTools bremst gerade. Versuch es in einer Minute noch einmal.');
        categories.mockRejectedValueOnce(new CtHttpError(500, 'SECRET'));
        await click(h.wrapper, TEXT.createCategories);
        expect(banner(h.wrapper)).toContain('(CtHttpError, HTTP 500)');
        expect(h.wrapper.text()).not.toContain('SECRET');
    });
});
