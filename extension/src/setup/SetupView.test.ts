/**
 * App layer (mounted): the setup wizard, pages 1–5 (wizard spec 5). The whole app over the fake ChurchTools and the
 * fake backend (`settings-harness.ts`): what a page creates is really stored there, rights are really checked.
 */
import type { VueWrapper } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BackendProblem, BackendUnreachable, UnexpectedResponse } from '../backend/problems';
import type { Permissions } from '../ct/types';
import { button, cleanup, click, ENCRYPTION_ID, ME, permissions, settle, start, STORE_ID, type HarnessOptions } from '../views/settings/settings-harness';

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
    confirmKey: 'Ich habe den privaten Schlüssel und das Passwort sicher und getrennt gespeichert.',
    next: 'Weiter',
    groupsSubmit: 'Gruppen einrichten',
    recheck: 'Erneut prüfen',
    someoneElse: 'Jemand anderes hat dieses Backend eingerichtet. Lösche config/credentials.php auf dem Server und beginne mit Schritt 2.',
};

/** A fresh instance: the operator, no settings value, the backend waiting for the setup. */
const FRESH: HarnessOptions = { path: '/', operator: true, settings: null, access: null, backendUnconfigured: true };

afterEach(cleanup);

let objectUrls: string[];
let revoked: string[];
let clicked: { download: string; href: string }[];
beforeEach(() => {
    objectUrls = [];
    revoked = [];
    clicked = [];
    let n = 0;
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn((blob: Blob) => (objectUrls.push(blob.type), `blob:${ORIGIN_BLOB}/${++n}`)) });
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

async function passKey(w: VueWrapper): Promise<void> {
    await passCategories(w);
    await click(w, TEXT.generate);
    await w.find<HTMLInputElement>('.cps-setup__confirm input[type="checkbox"]').setValue(true);
    await settle();
    await click(w, TEXT.next);
}

/** Types into a role's person search, waits for the debounce and picks the option. */
async function pick(w: VueWrapper, role: 'users' | 'admins', query: string, name: string): Promise<void> {
    await w.find(`.cps-setup__group--${role} input[role="combobox"]`).setValue(query);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await settle();
    const option = w.find(`.cps-setup__group--${role}`).findAll('[role="option"]').find((o) => o.find('.cps-picker__name').text() === name);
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

    it('409 on the second tab: the binding check text', async () => {
        // Another tab (or person) finished the setup of this backend meanwhile: it answers 409 already-configured.
        const h = await start({ ...FRESH, backendUnconfigured: false });
        await passBackend(h.wrapper);
        expect(heading(h.wrapper)).toBe('Schritt 2 von 10: Backend');
        expect(h.wrapper.text()).toContain('Dieses Backend ist schon eingerichtet.');
        expect(h.wrapper.text()).toContain(TEXT.someoneElse);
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

    it('a failed pre-check: named', async () => {
        const h = await outcome(() =>
            Promise.resolve({
                state: 'unconfigured',
                version: '0.1.4',
                tests: [
                    { name: 'PHP version and extensions', status: 'ok', message: '' },
                    { name: 'Config folder writable', status: 'fail', message: 'not writable' },
                ],
            }),
        );
        expect(h.wrapper.text()).toContain('Diese Prüfungen des Backends sind fehlgeschlagen:');
        expect(h.wrapper.findAll('.cps-setup__failed li').map((li) => li.text())).toEqual(['Config folder writable']);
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
        expect(created).toEqual([expect.stringContaining('encryptionSettings'), expect.stringContaining('passwordStore'), expect.stringContaining('Rechte')]);
        expect(created[0]).toContain(`ID ${ENCRYPTION_ID}`);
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
        expect(objectUrls).toHaveLength(2);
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

    it('a failing operator check right before the key write writes nothing', async () => {
        const h = await start(FRESH);
        await passCategories(h.wrapper);
        await click(h.wrapper, TEXT.generate);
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

    it('a key written meanwhile (another tab) is kept, not replaced', async () => {
        const h = await start(FRESH);
        await passCategories(h.wrapper);
        await click(h.wrapper, TEXT.generate);
        await h.fakeCt.as(ME, permissions({ operator: true })).createValue(7, ENCRYPTION_ID, JSON.stringify({ publicKey: 'OTHER' }));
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
        // Ruling W19: access holds both groups as soon as they exist, before any grant.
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
