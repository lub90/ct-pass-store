/**
 * App layer (mounted): startup order, every app state as the person sees it, the frame by role, routes and the dialog
 * container. Real `Auth`, real `ExtensionStore` over the fake ChurchTools, fake backend; only the browser is faked.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { VueWrapper } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppState } from './app/useAppState';
import { createSession } from './app/useSession';
import { LAST_LOGIN_KEY, LOGIN_KEY, LOGIN_RETRY_KEY, POPUP_MESSAGE, TOKEN_KEY } from './backend/auth';
import { BackendProblem, BackendUnreachable } from './backend/problems';
import { CtRateLimitedError, type CtApi } from 'ct-utils';
import { useConfirm } from 'ct-extension-utils';
import { ACCESS, ACCESS_ID, BACKEND, build, cleanup, CLIENT, EDITOR, ME, NOW, OPERATOR, ORIGIN, SETTINGS, SETTINGS_ID, settle, start, type Options } from './app-harness';

afterEach(cleanup);

/** The login data a page login leaves in sessionStorage before ChurchTools sends the person back. */
const seedLogin = (returnPath = '/about', extra: Record<string, string> = {}) => ({
    [LOGIN_KEY]: JSON.stringify({ state: 'state-1', verifier: 'v'.repeat(43), returnPath, backendUrl: BACKEND }),
    ...extra,
});

const TEXT = {
    loading: 'Lade …',
    noAccess: 'Du hast keinen Zugriff auf diese Erweiterung. Wende dich an die Verantwortlichen in deiner Gemeinde.',
    waiting: 'Die Erweiterung wird gerade eingerichtet. Wende dich bei Fragen an die Verantwortlichen in deiner Gemeinde.',
    update: 'Bitte aktualisiere die Erweiterung.',
    unavailable: 'Der Dienst ist gerade nicht erreichbar. Versuch es später noch einmal.',
    loginFailed: 'Die Anmeldung hat nicht geklappt. Lade die Seite neu.',
    updating: 'Der Dienst wird gerade aktualisiert. Versuch es später noch einmal.',
    outdated: 'Diese Installation stammt von einer älteren CtPassStore-Version. Installiere zuerst die letzte Version mit Datenumstellung (0.x) und stelle die Daten damit um.',
    page: 'Diese Seite kommt mit dem Einrichtungsassistenten.',
    needsAdmin: 'Diese Seite ist nur für Admins.',
    needsOperator: 'Diese Seite ist nur für Betreiber: Super-Admins, die sich selbst „Ansehen“ und „Eigene Kategorien erstellen“ für CtPassStore gegeben haben.',
    needsEditor: 'Diese Seite ist nur für Admins und für Personen, die die Einstellungen ändern dürfen.',
    /** „Mein Passwort“ shows the title of the settings texts (default of spec 4.6). */
    passwordTitle: 'Mein Zweitpasswort',
    duplicates: 'In ChurchTools sind mehrere Werte für „settings, access“ gespeichert. Die Erweiterung verwendet keinen davon, bis unter „Einstellungen“ ausgewählt ist, welcher bleibt.',
};

const navLinks = (w: VueWrapper) => w.findAll('nav a').map((a) => [a.text(), a.attributes('href')]);
/** A placeholder, or a real page (each draws its own header; state views and the missing-rights banner don't). */
const showsPage = (w: VueWrapper) => w.text().includes(TEXT.page) || w.find('main .ceu-page-head').exists();
/** „Mein Passwort“ (extension spec 4.2) is a real page, no placeholder. */
const showsPasswordPage = (w: VueWrapper) => w.find('h1').exists() && w.find('h1').text() === TEXT.passwordTitle;

/** The rights of the admin group (A1, A2): reads `settings` and `access`, edits neither. */
const ADMIN = { 'view custom category': [SETTINGS_ID, ACCESS_ID], 'view custom data': [SETTINGS_ID, ACCESS_ID] };

describe('frame by role (E3)', () => {
    it('a normal user gets the card without navigation and a footer link to /about', async () => {
        const { wrapper } = await start({ token: { admin: false } });
        expect(wrapper.find('.ceu-frame--card').exists()).toBe(true);
        expect(wrapper.find('nav').exists()).toBe(false);
        expect(wrapper.find('select').exists()).toBe(false);
        expect(wrapper.find('h1').text()).toBe(TEXT.passwordTitle);
        const footer = wrapper.find('footer a');
        expect(footer.text()).toBe('Über');
        expect(footer.attributes('href')).toBe('/about');
    });

    it('the footer of „Über“ leads back to „Mein Passwort“', async () => {
        const { wrapper } = await start({ token: { admin: false }, path: '/about' });
        expect(wrapper.find('h1').text()).toBe('Über');
        expect(wrapper.find('footer a').attributes('href')).toBe('/');
    });

    it('an admin gets the sidebar with the four entries and no footer', async () => {
        const { wrapper } = await start({ token: { admin: true } });
        expect(wrapper.find('.ceu-frame--sidebar').exists()).toBe(true);
        expect(navLinks(wrapper)).toEqual([
            ['Mein Passwort', '/'],
            ['Passwörter verwalten', '/manage'],
            ['Einstellungen', '/settings'],
            ['Über', '/about'],
        ]);
        expect(wrapper.find('nav a[aria-current="page"]').text()).toBe('Mein Passwort');
        expect(wrapper.find('footer').exists()).toBe(false);
    });

    it('marks the parent entry on a nested route and opens the same links from the phone menu', async () => {
        const { wrapper, router } = await start({ token: { admin: true }, path: '/manage/5' });
        expect(wrapper.find('nav a[aria-current="page"]').text()).toBe('Passwörter verwalten');
        const menu = wrapper.find('button[aria-expanded]');
        expect(menu.text()).toBe('Passwörter verwalten');
        await menu.trigger('click');
        expect(menu.attributes('aria-expanded')).toBe('true');
        await wrapper.find('nav a[href="/settings"]').trigger('click');
        await settle();
        expect(menu.attributes('aria-expanded')).toBe('false');
        expect(router.currentRoute.value.path).toBe('/settings');
        expect(wrapper.find('nav a[aria-current="page"]').text()).toBe('Einstellungen');
    });

    it('a user who is a settings editor also gets „Einstellungen“', async () => {
        const { wrapper } = await start({ token: { admin: false }, perms: EDITOR });
        expect(navLinks(wrapper)).toEqual([
            ['Mein Passwort', '/'],
            ['Einstellungen', '/settings'],
            ['Über', '/about'],
        ]);
    });

    it('the role follows the login answer, not ChurchTools rights alone', async () => {
        const { wrapper } = await start({ token: { admin: false }, perms: { ...EDITOR, 'create custom category': true }, superAdmin: true });
        expect(navLinks(wrapper).map(([, to]) => to)).not.toContain('/manage');
    });
});

describe('routes (spec 4.1)', () => {
    it('an unknown path shows „Seite nicht gefunden“ with a link to /', async () => {
        const { wrapper } = await start({ path: '/does/not/exist' });
        expect(wrapper.find('h1').text()).toBe('Seite nicht gefunden');
        expect(wrapper.find('main a[href="/"]').exists()).toBe(true);
    });

    it.each([
        ['/', 'Mein Zweitpasswort'],
        ['/manage', 'Passwörter verwalten'],
        ['/manage/5', 'Passwörter verwalten'],
        ['/settings', 'Einstellungen'],
        ['/settings/rules', 'Passwortregeln'],
        ['/settings/texts', 'Texte'],
        ['/settings/access', 'Zugriff'],
        ['/settings/access/clients/new', 'Maschinen-Client'],
        ['/settings/access/clients/wlan', 'Maschinen-Client'],
        ['/settings/backend', 'Backend & Status'],
        ['/settings/backup', 'Sicherung'],
        ['/settings/setup', 'Einrichtung'],
        ['/about', 'Über'],
    ])('%s is a page (%s)', async (path, title) => {
        const { wrapper } = await start({ token: { admin: true }, perms: OPERATOR, superAdmin: true, path });
        expect(wrapper.find('h1').text()).toBe(title);
    });

    it('/settings/backup is the backup page for the operator', async () => {
        const { wrapper } = await start({ token: { admin: true }, perms: OPERATOR, superAdmin: true, path: '/settings/backup' });
        expect(wrapper.find('h1').text()).toBe('Sicherung');
        expect(wrapper.find('main').text()).toContain('Bewahre die Datei an einem sicheren Ort auf.');
    });

    it.each(['/manage', '/manage/5', '/settings', '/settings/rules', '/settings/texts', '/settings/access', '/settings/access/clients/new', '/settings/access/clients/x', '/settings/backend'])(
        'a plain user on %s gets the missing-rights banner, not the page',
        async (path) => {
            const { wrapper } = await start({ token: { admin: false }, path });
            expect(showsPage(wrapper)).toBe(false);
            const banner = wrapper.find('main .ceu-banner--warning');
            expect(banner.exists()).toBe(true);
            expect(banner.text()).toMatch(/^Diese Seite ist nur für Admins/);
            expect(wrapper.find('main a[href="/"]').exists()).toBe(true);
            // The card's footer keeps its link to „Über“ next to the banner (spec 4.1).
            expect(wrapper.find('footer a[href="/about"]').exists()).toBe(true);
        },
    );

    it.each([
        ['/manage', TEXT.needsAdmin],
        ['/settings/backup', TEXT.needsOperator],
        ['/settings/setup', TEXT.needsOperator],
        ['/settings', TEXT.needsEditor],
    ])('the banner on %s names the missing right', async (path, text) => {
        const { wrapper } = await start({ token: { admin: false }, path });
        expect(wrapper.find('main .ceu-banner--warning').text()).toBe(text);
    });

    it.each(['/settings', '/settings/rules', '/settings/texts', '/settings/access', '/settings/access/clients/x', '/settings/backend'])(
        'a settings editor who is no admin gets the page %s',
        async (path) => {
            const { wrapper } = await start({ token: { admin: false }, perms: EDITOR, path });
            expect(showsPage(wrapper)).toBe(true);
        },
    );

    it.each(['/manage', '/manage/5'])('a settings editor who is no admin does not get %s', async (path) => {
        const { wrapper } = await start({ token: { admin: false }, perms: EDITOR, path });
        expect(showsPage(wrapper)).toBe(false);
        expect(wrapper.find('main .ceu-banner--warning').text()).toBe(TEXT.needsAdmin);
    });

    // W3: only the operator (super admin with `view` and `create custom category`) gets setup and backup.
    describe.each(['/settings/backup', '/settings/setup'])('%s (operator only)', (path) => {
        it.each([
            ['a plain user', { token: { admin: false } }],
            ['a settings editor who is no admin', { token: { admin: false }, perms: EDITOR }],
            ['an admin without the operator rights', { token: { admin: true } }],
            ['a non-super-admin with create custom category (ChurchTools refuses the origins call)', { token: { admin: true }, perms: OPERATOR }],
            ['a super admin without create custom category', { token: { admin: true }, superAdmin: true }],
        ] satisfies [string, Options][])('%s gets the banner, not the page', async (_who, o) => {
            const { wrapper } = await start({ ...o, path });
            expect(showsPage(wrapper)).toBe(false);
            expect(wrapper.find('main .ceu-banner--warning').text()).toBe(TEXT.needsOperator);
        });
    });

    it('everyone with access gets /', async () => {
        const { wrapper } = await start({ token: { admin: false }, path: '/' });
        expect(showsPasswordPage(wrapper)).toBe(true);
    });

    it('everyone with access gets /about', async () => {
        const { wrapper } = await start({ token: { admin: false }, path: '/about' });
        expect(showsPage(wrapper)).toBe(true);
    });

    it('the callback route reached inside the running app goes to /', async () => {
        const { router, wrapper } = await start({ token: { admin: true } });
        await router.push('/auth/callback');
        await settle();
        expect(router.currentRoute.value.path).toBe('/');
        expect(wrapper.find('h1').text()).toBe(TEXT.passwordTitle);
    });
});

describe('startup order (spec 7.1)', () => {
    it('configures Auth with the settings and binds whoami before deciding on a page login', async () => {
        const { calls, assigned, storage, wrapper } = await start({ token: null, path: '/settings/rules?x=1' });
        expect(calls.indexOf('configure')).toBeGreaterThanOrEqual(0);
        expect(calls.indexOf('configure')).toBeLessThan(calls.indexOf('bindPerson'));
        expect(calls.indexOf('bindPerson')).toBeLessThan(calls.indexOf('startPageLogin'));
        expect(assigned).toHaveLength(1);
        const url = new URL(assigned[0]!);
        expect(url.origin + url.pathname).toBe(`${ORIGIN}/oauth/authorize`);
        expect(url.searchParams.get('client_id')).toBe(CLIENT);
        expect(JSON.parse(storage.getItem(LOGIN_KEY)!)).toMatchObject({ returnPath: '/settings/rules?x=1', backendUrl: BACKEND });
        // The page leaves: only the loading line, no page, no navigation.
        expect(wrapper.find('main').text()).toBe(TEXT.loading);
        expect(wrapper.find('nav').exists()).toBe(false);
    });

    it('passes the settings and whoami to Auth', async () => {
        const { auth } = await start({ token: { admin: false } });
        expect(auth.configure).toHaveBeenCalledWith({ backendUrl: BACKEND, clientId: CLIENT });
        expect(auth.bindPerson).toHaveBeenCalledWith(ME);
    });

    it('a stored token of another person is not used: a page login starts', async () => {
        const { assigned, wrapper } = await start({ token: { admin: true, person: 2 } });
        expect(assigned).toHaveLength(1);
        expect(wrapper.find('nav').exists()).toBe(false);
    });

    it('a page login that just completed without a usable token is backend-error, without a redirect (loop guard)', async () => {
        const { assigned, wrapper, auth } = await startWithStorage({ [LAST_LOGIN_KEY]: String(NOW - 1000) });
        expect(assigned).toEqual([]);
        expect(auth.startPageLogin).not.toHaveBeenCalled();
        expect(wrapper.text()).toContain(TEXT.loginFailed);
        // „Erneut anmelden“ is the person's own choice and passes the guard.
        await wrapper.find('button').trigger('click');
        await settle();
        expect(assigned).toHaveLength(1);
    });

    it('a page login long enough ago does not block a new one', async () => {
        const { assigned } = await startWithStorage({ [LAST_LOGIN_KEY]: String(NOW - 60_000) });
        expect(assigned).toHaveLength(1);
    });

    it('never asks Auth before ChurchTools and the settings are known', async () => {
        const { calls } = await start({ token: null, settings: null });
        expect(calls).toEqual([]);
    });

    it('a page login that cannot start (no sessionStorage) is backend-error with the login text, no redirect', async () => {
        const { wrapper, assigned, calls } = await start({ token: null, noStorage: true });
        expect(calls).toContain('startPageLogin');
        expect(assigned).toEqual([]);
        expect(wrapper.text()).toContain(TEXT.loginFailed);
        expect(wrapper.text()).not.toContain(TEXT.updating);
        expect(wrapper.find('nav').exists()).toBe(false);
    });

    it('„Erneut anmelden“ comes back to the full path the person was on', async () => {
        const { wrapper, assigned, storage } = await startWithStorage({ [LAST_LOGIN_KEY]: String(NOW - 1000) }, { path: '/about?tab=x#top' });
        expect(assigned).toEqual([]);
        await wrapper.find('button').trigger('click');
        await settle();
        expect(assigned).toHaveLength(1);
        expect(JSON.parse(storage.getItem(LOGIN_KEY)!)).toMatchObject({ returnPath: '/about?tab=x#top' });
    });

    it('start() runs once however often it is called', async () => {
        const whoami = vi.fn();
        const built = await build({ ct: (ct) => ({ ...ct, whoami: (...a) => (whoami(), ct.whoami(...a)) }) });
        const app = createAppState({
            services: built.services,
            router: built.router,
            session: createSession(built.auth, () => built.router.currentRoute.value.fullPath),
            callbackWindow: built.win,
            appVersion: '0.1.0',
        });
        const first = app.start();
        expect(app.start()).toBe(first);
        await first;
        await app.start();
        await settle();
        expect(whoami).toHaveBeenCalledOnce();
        expect(built.calls.filter((c) => c === 'configure')).toHaveLength(1);
        expect(app.state.value).toBe('user');
    });

    it('lists the settings values once at startup', async () => {
        const listed: number[] = [];
        await start({ ct: (ct) => ({ ...ct, values: (m, c) => (listed.push(c), ct.values(m, c)) }) });
        expect(listed.filter((c) => c === SETTINGS_ID)).toHaveLength(1);
    });
});

/** `start` without a token but with extra sessionStorage entries. */
function startWithStorage(entries: Record<string, string>, o: Options = {}) {
    return start({ token: null, ...o, storage: entries });
}

describe('/auth/callback (spec 7.1, 8.2)', () => {
    it('as a page: binds the person before completing, ends on the remembered path as user', async () => {
        const seededLogin = seedLogin();
        const { wrapper, router, calls, assigned } = await startWithStorage(seededLogin, { path: '/auth/callback?code=good-code&state=state-1' });
        expect(calls.indexOf('bindPerson')).toBeLessThan(calls.indexOf('completePageLogin'));
        expect(calls.indexOf('configure')).toBeLessThan(calls.indexOf('completePageLogin'));
        expect(router.currentRoute.value.fullPath).toBe('/about');
        expect(wrapper.find('h1').text()).toBe('Über');
        expect(assigned).toEqual([]);
    });

    it('a login answer for another person is refused: backend-error, the code leaves the address', async () => {
        const seededLogin = seedLogin();
        const { wrapper, router, storage } = await startWithStorage(seededLogin, { path: '/auth/callback?code=good-code&state=state-1', backend: { personId: 2 } });
        expect(wrapper.text()).toContain(TEXT.loginFailed);
        expect(router.currentRoute.value.fullPath).toBe('/');
        expect(storage.getItem(TOKEN_KEY)).toBeNull();
        expect(wrapper.find('nav').exists()).toBe(false);
    });

    it('a wrong state is backend-error with the login text, and the code leaves the address', async () => {
        const seededLogin = seedLogin();
        const { wrapper, router } = await startWithStorage(seededLogin, { path: '/auth/callback?code=secret-code&state=other' });
        expect(wrapper.text()).toContain(TEXT.loginFailed);
        expect(router.currentRoute.value.fullPath).toBe('/');
        expect(wrapper.html()).not.toContain('secret-code');
    });

    it('oauth-code-invalid retries the login once', async () => {
        const seededLogin = seedLogin();
        const { wrapper, assigned, storage, router } = await startWithStorage(seededLogin, { path: '/auth/callback?code=used-code&state=state-1' });
        expect(assigned).toHaveLength(1);
        expect(storage.getItem(LOGIN_RETRY_KEY)).toBe(String(NOW));
        expect(router.currentRoute.value.fullPath).toBe('/');
        expect(wrapper.find('main').text()).toBe(TEXT.loading);
    });

    it('a second oauth-code-invalid within 60 s shows the login text instead of looping', async () => {
        const seeded = seedLogin('/about', { [LOGIN_RETRY_KEY]: String(NOW - 5000) });
        const { wrapper, assigned, router } = await startWithStorage(seeded, { path: '/auth/callback?code=used-code&state=state-1' });
        expect(assigned).toEqual([]);
        expect(wrapper.text()).toContain(TEXT.loginFailed);
        expect(router.currentRoute.value.fullPath).toBe('/');
    });

    it('no-service-access at the login is no-access (row 6)', async () => {
        const seededLogin = seedLogin('/');
        const { wrapper } = await startWithStorage(seededLogin, { path: '/auth/callback?code=good-code&state=state-1', backend: { noServiceAccess: true } });
        expect(wrapper.find('main').text()).toBe(TEXT.noAccess);
    });

    it('an unreachable backend at the login: users see the short text (row 7)', async () => {
        const seededLogin = seedLogin('/');
        const { wrapper } = await startWithStorage(seededLogin, {
            path: '/auth/callback?code=good-code&state=state-1',
            login: async () => {
                throw new BackendUnreachable();
            },
        });
        expect(wrapper.text()).toContain(TEXT.unavailable);
        expect(wrapper.find('a[href="/settings/backend"]').exists()).toBe(false);
        expect(wrapper.find('nav').exists()).toBe(false);
    });

    it('settings editors see the problem, its detail as plain text and a link to „Backend & Status“ (row 7, 3.1.2)', async () => {
        const seededLogin = seedLogin('/');
        const problem = new BackendProblem('misconfigured', 500);
        problem.detail = '<b>BACKEND_KEY</b> missing';
        const { wrapper, router } = await startWithStorage(seededLogin, {
            path: '/auth/callback?code=good-code&state=state-1',
            perms: EDITOR,
            login: async () => {
                throw problem;
            },
        });
        expect(wrapper.text()).toContain('Der Dienst ist noch nicht richtig eingerichtet.');
        expect(wrapper.text()).not.toContain(TEXT.unavailable);
        expect(wrapper.find('details').text()).toContain('<b>BACKEND_KEY</b> missing');
        expect(wrapper.find('details b').exists()).toBe(false);
        const link = wrapper.find('main a[href="/settings/backend"]');
        expect(link.exists()).toBe(true);
        expect(navLinks(wrapper)).toEqual([
            ['Mein Passwort', '/'],
            ['Einstellungen', '/settings'],
        ]);
        await link.trigger('click');
        await settle();
        expect(router.currentRoute.value.path).toBe('/settings/backend');
        expect(wrapper.find('h1').text()).toBe('Backend & Status');
    });

    const unreachable = async () => {
        throw new BackendUnreachable();
    };
    const rejectCategories = (ct: CtApi): CtApi => ({ ...ct, categories: () => Promise.reject(new Error('network')) });

    it.each([
        ['the module is not found', (ct: CtApi): CtApi => ({ ...ct, moduleId: async () => null })],
        ['the categories cannot be read', rejectCategories],
    ])('when %s, nobody counts as settings editor: card, no link, no settings page in backend-error', async (_name, appCt) => {
        const { wrapper, router } = await startWithStorage(seedLogin('/settings/backend'), { path: '/auth/callback?code=good-code&state=state-1', login: unreachable, appCt });
        expect(wrapper.text()).toContain(TEXT.unavailable);
        expect(wrapper.find('.ceu-frame--card').exists()).toBe(true);
        expect(wrapper.find('a[href="/settings/backend"]').exists()).toBe(false);
        await router.push('/settings/backend');
        await settle();
        expect(showsPage(wrapper)).toBe(false);
    });

    it('a settings editor whose categories cannot be read is not recognised as one', async () => {
        const { wrapper } = await startWithStorage(seedLogin('/'), { path: '/auth/callback?code=good-code&state=state-1', login: unreachable, perms: EDITOR, appCt: rejectCategories });
        expect(wrapper.text()).toContain(TEXT.unavailable);
        expect(wrapper.find('nav').exists()).toBe(false);
        expect(wrapper.find('a[href="/settings/backend"]').exists()).toBe(false);
    });

    it('an admin whose categories cannot be read is not recognised as one in backend-error (fail closed)', async () => {
        const { wrapper } = await startWithStorage(seedLogin('/'), { path: '/auth/callback?code=good-code&state=state-1', login: unreachable, perms: ADMIN, appCt: rejectCategories });
        expect(wrapper.find('main').text()).toContain(TEXT.unavailable);
        expect(wrapper.find('nav').exists()).toBe(false);
        expect(wrapper.find('a[href="/settings/backend"]').exists()).toBe(false);
    });

    it('in backend-error, settings editors still do not get the admin-only settings pages', async () => {
        const { wrapper, router } = await startWithStorage(seedLogin('/'), {
            path: '/auth/callback?code=good-code&state=state-1',
            perms: EDITOR,
            login: unreachable,
        });
        await router.push('/settings/backend');
        await settle();
        expect(wrapper.find('h1').text()).toBe('Backend & Status');
        await router.push('/settings/backup');
        await settle();
        expect(wrapper.find('h1').exists()).toBe(false);
        expect(showsPage(wrapper)).toBe(false);
        expect(wrapper.find('main .ceu-banner--warning').text()).toBe(TEXT.needsOperator);
    });

    /** The start of the missing-rights banner of every settings page. */
    const MISSING_RIGHT = 'Dir fehlt in ChurchTools das Recht';
    /** A settings editor whose login failed (unreachable backend): row 7, backend-error. */
    async function editorInBackendError(o: Options = {}) {
        const started = await startWithStorage(seedLogin('/'), { path: '/auth/callback?code=good-code&state=state-1', perms: EDITOR, login: unreachable, ...o });
        // Row 7 as a settings editor sees it: the problem with its link to „Backend & Status“, the editor's navigation.
        expect(started.wrapper.find('main h1').exists()).toBe(false);
        expect(started.wrapper.find('main a[href="/settings/backend"]').exists()).toBe(true);
        expect(navLinks(started.wrapper)).toEqual([
            ['Mein Passwort', '/'],
            ['Einstellungen', '/settings'],
        ]);
        return started;
    }
    const storedSettings = (fakeCt: { dumpValues(): { dataCategoryId: number; value: string }[] }) =>
        fakeCt.dumpValues().filter((v) => v.dataCategoryId === SETTINGS_ID).map((v) => JSON.parse(v.value) as Record<string, unknown>);

    it('in backend-error, a settings editor can repair the address on „Backend & Status“ (3.1.2): form, danger dialog, saved, reload note, no self-test', async () => {
        const { wrapper, router, fakeCt, backendCalls } = await editorInBackendError();
        await router.push('/settings/backend');
        await settle();
        expect(wrapper.text()).not.toContain(MISSING_RIGHT);
        const input = wrapper.find<HTMLInputElement>('#cps-backend-url');
        expect(input.element.value).toBe(BACKEND);
        await input.setValue('https://pw-new.example');
        await settle();
        const save = wrapper.findAll('button').find((b) => b.text() === 'Speichern')!;
        save.element.click();
        await settle();
        const dialog = document.querySelector<HTMLElement>('.ceu-confirm__dialog')!;
        expect(dialog.querySelector('.ceu-confirm__title')?.textContent?.trim()).toBe('Backend-Adresse ändern?');
        [...dialog.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Adresse ändern')!.click();
        await settle();
        expect(storedSettings(fakeCt)).toEqual([{ ...SETTINGS, backendUrl: 'https://pw-new.example', revision: 2 }]);
        expect(wrapper.find('.cps-backend__reload').text()).toContain('Die neue Adresse gilt erst, wenn die Seite neu geladen ist.');
        expect(backendCalls).not.toContain('selfTest');
    });

    it('in backend-error, a settings editor sees why the self-test can’t run and can log in again', async () => {
        const { wrapper, router, assigned } = await editorInBackendError();
        await router.push('/settings/backend');
        await settle();
        const selfTest = wrapper.find('.cps-backend__selftest');
        expect(selfTest.text()).toContain('Backend-Version: unbekannt, solange die Anmeldung nicht klappt');
        expect(selfTest.text()).toContain('Der Selbsttest braucht eine Anmeldung beim Backend, und die hat nicht geklappt.');
        await selfTest.findAll('button').find((b) => b.text() === 'Erneut anmelden')!.trigger('click');
        await settle();
        expect(assigned).toHaveLength(1);
    });

    it('in backend-error, a settings editor gets „Passwortregeln“ with the stored length', async () => {
        const { wrapper, router } = await editorInBackendError({ settings: { ...SETTINGS, passwordLength: 23 } });
        await router.push('/settings/rules');
        await settle();
        expect(wrapper.find('h1').text()).toBe('Passwortregeln');
        expect(wrapper.text()).not.toContain(MISSING_RIGHT);
        expect(wrapper.find<HTMLInputElement>('main form .cps-rules__length').element.value).toBe('23');
    });

    it('in backend-error, a settings editor gets „Zugriff“ with the stored groups', async () => {
        const { wrapper, router } = await editorInBackendError({ access: { ...ACCESS, groups: { ...ACCESS.groups, admins: { groupId: 4711, createdBySetup: true } } } });
        await router.push('/settings/access');
        await settle();
        expect(wrapper.find('h1').text()).toBe('Zugriff');
        expect(wrapper.text()).not.toContain(MISSING_RIGHT);
        expect(wrapper.find('main [data-role="admins"] .cps-access__group-link').attributes('href')).toContain('4711');
    });

    it('in backend-error, „Backend & Status“ offers the operator to reconnect, and the link opens the reconnect', async () => {
        const { wrapper, router } = await editorInBackendError({ perms: { ...EDITOR, ...OPERATOR }, superAdmin: true });
        await router.push('/settings/backend');
        await settle();
        await wrapper.find('.cps-backend__selftest a[href="/settings/setup"]').trigger('click');
        await settle();
        expect(router.currentRoute.value.path).toBe('/settings/setup');
        expect(wrapper.find('h1').text()).toBe('Einrichtung');
    });

    it('in backend-error, a settings editor who is no operator gets no link to reconnect', async () => {
        const { wrapper, router } = await editorInBackendError();
        await router.push('/settings/backend');
        await settle();
        expect(wrapper.find('.cps-backend__selftest a').exists()).toBe(false);
    });

    /** The login failed, for a member of the admin group (A2): nothing says `admin: true`, only the ChurchTools rights. */
    async function adminInBackendError(o: Options = {}) {
        const started = await startWithStorage(seedLogin('/'), { path: '/auth/callback?code=good-code&state=state-1', perms: ADMIN, login: unreachable, ...o });
        expect(navLinks(started.wrapper)).toEqual([
            ['Mein Passwort', '/'],
            ['Einstellungen', '/settings'],
        ]);
        return started;
    }

    it('in backend-error, an admin sees the problem with its details and gets to „Backend & Status“', async () => {
        const problem = new BackendProblem('misconfigured', 500);
        problem.detail = 'BACKEND_KEY missing';
        const { wrapper } = await adminInBackendError({ login: () => Promise.reject(problem) });
        expect(wrapper.find('main').text()).toContain('Der Dienst ist noch nicht richtig eingerichtet.');
        expect(wrapper.find('details').text()).toContain('BACKEND_KEY missing');
        expect(wrapper.find('main a[href="/settings/backend"]').exists()).toBe(true);
    });

    it('in backend-error, „Backend & Status“ shows an admin the address, why the login failed and „Erneut anmelden“; no save, no self-test', async () => {
        const problem = new BackendProblem('misconfigured', 500);
        problem.detail = '<b>BACKEND_KEY</b> missing';
        const { wrapper, router, assigned, backendCalls } = await adminInBackendError({ login: () => Promise.reject(problem) });
        await router.push('/settings/backend');
        await settle();
        const address = wrapper.find<HTMLInputElement>('#cps-backend-url');
        expect(address.element.value).toBe(BACKEND);
        expect(address.element.matches(':disabled')).toBe(true);
        const buttons = wrapper.findAll('main button').map((b) => b.text());
        expect(buttons).toEqual(['Erneut anmelden']);
        const selfTest = wrapper.find('.cps-backend__selftest');
        expect(selfTest.text()).toContain('Backend-Version: unbekannt, solange die Anmeldung nicht klappt');
        expect(selfTest.text()).toContain('Der Selbsttest braucht eine Anmeldung beim Backend, und die hat nicht geklappt.');
        expect(selfTest.text()).toContain('Der Dienst ist noch nicht richtig eingerichtet.');
        expect(selfTest.text()).not.toContain('dürfen nur Admins');
        expect(selfTest.find('details').text()).toContain('<b>BACKEND_KEY</b> missing');
        expect(selfTest.find('details b').exists()).toBe(false);
        expect(backendCalls).not.toContain('selfTest');
        expect(assigned).toEqual([]);
        await wrapper.find('main button').trigger('click');
        await settle();
        expect(assigned).toHaveLength(1);
    });

    it.each([
        ['/settings/rules', '#cps-rules-length'],
        ['/settings/texts', '#cps-texts-de-title'],
    ])('in backend-error, an admin sees %s read-only', async (path, field) => {
        const { wrapper, router } = await adminInBackendError();
        await router.push(path);
        await settle();
        expect(wrapper.find(field).element.matches(':disabled')).toBe(true);
        expect(wrapper.findAll('main button').filter((b) => b.attributes('role') !== 'switch')).toHaveLength(0);
        expect(wrapper.text()).not.toContain(MISSING_RIGHT);
    });

    it('in backend-error, an admin sees „Zugriff“ with the stored groups, without anything to change', async () => {
        const access = { ...ACCESS, groups: { ...ACCESS.groups, admins: { groupId: 4711, createdBySetup: true } }, machineClients: [{ id: 'wlan' }] };
        const { wrapper, router } = await adminInBackendError({ access });
        await router.push('/settings/access');
        await settle();
        expect(wrapper.find('main [data-role="admins"] .cps-access__group-link').attributes('href')).toContain('4711');
        // The stored client is listed (a broken one here), but without „Entfernen“.
        expect(wrapper.find('main').text()).toContain('wlan');
        expect(wrapper.text()).not.toContain(MISSING_RIGHT);
        expect(wrapper.findAll('main button')).toHaveLength(0);
    });

    it('in backend-error, the overview opens all four cards for an admin and asks the backend nothing', async () => {
        const { wrapper, router, backendCalls } = await adminInBackendError();
        await router.push('/settings');
        await settle();
        expect(wrapper.findAll('main a.ceu-linkcard').map((c) => c.attributes('href'))).toEqual(['/settings/rules', '/settings/texts', '/settings/access', '/settings/backend']);
        expect(backendCalls).not.toContain('selfTest');
    });

    it('in backend-error, users do not get the settings pages', async () => {
        const seededLogin = seedLogin('/settings/backend');
        const { wrapper } = await startWithStorage(seededLogin, {
            path: '/auth/callback?code=good-code&state=state-1',
            login: async () => {
                throw new BackendUnreachable();
            },
        });
        expect(showsPage(wrapper)).toBe(false);
    });

    it('in a popup hands code and state to the opener and closes, reading nothing', async () => {
        const opener = { postMessage: vi.fn() };
        const state = `p.${'x'.repeat(43)}`;
        const whoami = vi.fn();
        const { win, calls, wrapper } = await start({
            path: `/auth/callback?code=c2&state=${state}`,
            opener,
            ct: (ct) => ({ ...ct, whoami: (...a) => (whoami(), ct.whoami(...a)) }),
        });
        expect(opener.postMessage).toHaveBeenCalledExactlyOnceWith({ type: POPUP_MESSAGE, code: 'c2', state }, ORIGIN);
        expect(win.close).toHaveBeenCalledOnce();
        expect(whoami).not.toHaveBeenCalled();
        expect(calls).toEqual([]);
        expect(wrapper.find('main').text()).toBe('Anmeldung wird abgeschlossen …');
    });

    it('in a popup hands the code over also while the settings have no backendUrl (the setup wizard\'s binding login)', async () => {
        const opener = { postMessage: vi.fn() };
        const state = `p.${'y'.repeat(43)}`;
        const withoutBackend: Partial<typeof SETTINGS> = { ...SETTINGS };
        delete withoutBackend.backendUrl;
        const { win } = await start({ path: `/auth/callback?code=c3&state=${state}`, opener, settings: withoutBackend });
        expect(opener.postMessage).toHaveBeenCalledExactlyOnceWith({ type: POPUP_MESSAGE, code: 'c3', state }, ORIGIN);
        expect(win.close).toHaveBeenCalledOnce();
    });

    it('a popup callback without an opener is a failed login; nothing is posted', async () => {
        const { wrapper, router, calls } = await start({ path: `/auth/callback?code=c2&state=p.${'x'.repeat(43)}`, token: null });
        expect(wrapper.text()).toContain(TEXT.loginFailed);
        expect(router.currentRoute.value.fullPath).toBe('/');
        expect(calls).not.toContain('completePageLogin');
    });

    it('a malformed popup state posts nothing and does not close', async () => {
        const opener = { postMessage: vi.fn() };
        const { win, wrapper } = await start({ path: '/auth/callback?code=c2&state=p.', opener, token: null });
        expect(opener.postMessage).not.toHaveBeenCalled();
        expect(win.close).not.toHaveBeenCalled();
        expect(wrapper.text()).toContain(TEXT.loginFailed);
    });

    it.each(['/Auth/Callback', '/AUTH/CALLBACK/', '/auth/callback/'])('%s is the callback too (case, trailing slash)', async (path) => {
        const { router, wrapper, assigned } = await startWithStorage(seedLogin(), { path: `${path}?code=good-code&state=state-1` });
        expect(router.currentRoute.value.fullPath).toBe('/about');
        expect(wrapper.find('h1').text()).toBe('Über');
        expect(assigned).toEqual([]);
    });

    it('a popup on /auth/callback/ (trailing slash) is forwarded and closed, reading nothing', async () => {
        const opener = { postMessage: vi.fn() };
        const state = `p.${'x'.repeat(43)}`;
        const whoami = vi.fn();
        const { win, calls } = await start({
            path: `/auth/callback/?code=c2&state=${state}`,
            opener,
            ct: (ct) => ({ ...ct, whoami: (...a) => (whoami(), ct.whoami(...a)) }),
        });
        expect(opener.postMessage).toHaveBeenCalledExactlyOnceWith({ type: POPUP_MESSAGE, code: 'c2', state }, ORIGIN);
        expect(win.close).toHaveBeenCalledOnce();
        expect(whoami).not.toHaveBeenCalled();
        expect(calls).toEqual([]);
    });

    it('a declined popup login closes quietly: no message, no alert, nothing read, no page login', async () => {
        const opener = { postMessage: vi.fn() };
        const whoami = vi.fn();
        const { win, calls, wrapper, assigned } = await start({
            path: `/auth/callback?error=access_denied&state=p.${'x'.repeat(43)}`,
            opener,
            ct: (ct) => ({ ...ct, whoami: (...a) => (whoami(), ct.whoami(...a)) }),
        });
        expect(win.close).toHaveBeenCalledOnce();
        expect(opener.postMessage).not.toHaveBeenCalled();
        expect(whoami).not.toHaveBeenCalled();
        expect(calls).toEqual([]);
        expect(assigned).toEqual([]);
        expect(wrapper.find('[role="alert"]').exists()).toBe(false);
    });

    it('a page-login state with an opener present completes as a page login (no message, no close)', async () => {
        const opener = { postMessage: vi.fn() };
        const { win, calls, router } = await startWithStorage(seedLogin(), { path: '/auth/callback?code=good-code&state=state-1', opener });
        expect(calls).toContain('completePageLogin');
        expect(opener.postMessage).not.toHaveBeenCalled();
        expect(win.close).not.toHaveBeenCalled();
        expect(router.currentRoute.value.fullPath).toBe('/about');
    });

    it('code and state leave the address before ChurchTools is read, and the login still completes', async () => {
        let answer!: () => void;
        const asked = vi.fn();
        const { router, wrapper } = await startWithStorage(seedLogin(), {
            path: '/auth/callback?code=good-code&state=state-1',
            ct: (ct, router) => ({
                ...ct,
                whoami: (...a) => {
                    asked(router.currentRoute.value.fullPath);
                    return new Promise((resolve) => (answer = () => resolve(ct.whoami(...a))));
                },
            }),
        });
        expect(asked).toHaveBeenCalledExactlyOnceWith('/auth/callback');
        expect(router.currentRoute.value.fullPath).toBe('/auth/callback');
        expect(wrapper.find('main').text()).toBe('Anmeldung wird abgeschlossen …');
        answer();
        await settle();
        expect(router.currentRoute.value.fullPath).toBe('/about');
        expect(wrapper.find('h1').text()).toBe('Über');
    });

    it('leaves the callback address also when setup is needed', async () => {
        const { router, wrapper } = await start({ path: '/auth/callback?code=c9&state=s9', settings: null });
        expect(router.currentRoute.value.fullPath).toBe('/');
        expect(wrapper.text()).toContain(TEXT.waiting);
    });
});

describe('app states as shown (spec 3.2)', () => {
    it('row 1: only the loading line while ChurchTools answers, no page and no navigation', async () => {
        const { wrapper } = await start({ token: { admin: true }, ct: (ct) => ({ ...ct, whoami: () => new Promise(() => undefined) }) });
        expect(wrapper.find('main').text()).toBe(TEXT.loading);
        expect(wrapper.find('main [role="status"]').exists()).toBe(true);
        expect(wrapper.find('nav').exists()).toBe(false);
        expect(showsPasswordPage(wrapper)).toBe(false);
    });

    it('row 1: no page while the settings are being read', async () => {
        const { wrapper } = await start({ token: { admin: true }, ct: (ct) => ({ ...ct, values: () => new Promise(() => undefined) }) });
        expect(wrapper.find('main').text()).toBe(TEXT.loading);
    });

    it('row 2: nobody logged in to ChurchTools → no-access, no login', async () => {
        const { wrapper, assigned } = await start({ person: null, token: null });
        expect(wrapper.find('main').text()).toBe(TEXT.noAccess);
        expect(assigned).toEqual([]);
    });

    it('row 2: without the view right → no-access, even with a valid token', async () => {
        const { wrapper } = await start({ perms: { view: false }, token: { admin: true } });
        expect(wrapper.find('main').text()).toBe(TEXT.noAccess);
        expect(wrapper.find('nav').exists()).toBe(false);
    });

    it('row 2: without the view right and without a token → no-access, no login and nothing asked of Auth', async () => {
        const { wrapper, assigned, calls } = await start({ perms: { view: false }, token: null });
        expect(wrapper.find('main').text()).toBe(TEXT.noAccess);
        expect(assigned).toEqual([]);
        expect(calls).toEqual([]);
    });

    it('a ChurchTools failure shows settings editors no link to „Backend & Status“ and no sidebar', async () => {
        const { wrapper } = await start({ perms: EDITOR, ct: (ct) => ({ ...ct, values: () => Promise.reject(new Error('network')) }) });
        expect(wrapper.text()).toContain('ChurchTools antwortet gerade nicht. Versuch es gleich noch einmal.');
        expect(wrapper.find('a[href="/settings/backend"]').exists()).toBe(false);
        expect(wrapper.find('.ceu-frame--card').exists()).toBe(true);
    });

    it('a ChurchTools failure is backend-error naming ChurchTools, not „not set up“', async () => {
        const { wrapper } = await start({ ct: (ct) => ({ ...ct, globalPermissions: () => Promise.reject(new Error('network')) }) });
        expect(wrapper.text()).toContain('ChurchTools antwortet gerade nicht. Versuch es gleich noch einmal.');
        expect(wrapper.text()).not.toContain(TEXT.waiting);
    });

    it('a ChurchTools rate limit names the minutes (8.3)', async () => {
        const { wrapper } = await start({
            ct: (ct) => ({ ...ct, values: () => Promise.reject(new CtRateLimitedError(150_000)) }),
        });
        expect(wrapper.text()).toContain('ChurchTools bremst gerade. Versuch es in 3 Minuten noch einmal.');
        expect(wrapper.find('button').exists()).toBe(false);
    });

    it('a ChurchTools rate limit of one minute says „einer Minute“ (8.3)', async () => {
        const { wrapper } = await start({
            ct: (ct) => ({ ...ct, values: () => Promise.reject(new CtRateLimitedError(30_000)) }),
        });
        expect(wrapper.text()).toContain('ChurchTools bremst gerade. Versuch es in einer Minute noch einmal.');
    });

    it('the session banner („Sitzung erneuern“) is part of the frame, on every page', async () => {
        const { wrapper, session } = await start({ token: { admin: false }, path: '/about', session: true });
        expect(wrapper.text()).not.toContain('Deine Sitzung ist abgelaufen.');
        session!.needsRenewal.value = true;
        await settle();
        expect(wrapper.find('main .ceu-banner--warning').text()).toContain('Deine Sitzung ist abgelaufen.');
        expect(wrapper.findAll('button').some((b) => b.text() === 'Sitzung erneuern')).toBe(true);
    });

    // What an outdated installation shows comes from the migration's folder (its `app.test.ts`) or, without one, the
    // core notice (`views/StateView.test.ts`); what holds either way is checked here.
    it.each([
        ['old layout', { settings: { adminUsers: [1], readAccessUsers: [2] } }],
        ['setupCompleted next to valid settings with backendUrl', { setupCompletedCategory: true }],
    ])('row 3 stops the login: %s, no token', async (_case, o) => {
        const { assigned, calls } = await start({ ...o, token: null });
        expect(assigned).toEqual([]);
        expect(calls).toEqual([]);
    });

    /** The migration folders there are (none once the last one is deleted). */
    const migrationFolders = () => {
        const dir = path.join(import.meta.dirname, 'migrations');
        return fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(dir, e.name)) : [];
    };
    // Holds with and without a migration folder, so it never vanishes: without one, everybody gets the fixed notice
    // (wizard spec 7 „Folder, hooks and deletion“); with one, what row 3 shows is that folder's `app.test.ts`.
    it.each([
        ['the operator, old layout', { settings: { adminUsers: [1], readAccessUsers: [2] }, perms: OPERATOR, superAdmin: true }],
        ['the operator, setupCompleted', { setupCompletedCategory: true, perms: OPERATOR, superAdmin: true }],
        ['a user, old layout', { settings: { adminUsers: [1], readAccessUsers: [2] } }],
        ['a user, setupCompleted', { setupCompletedCategory: true }],
    ] as [string, Options][])('row 3 without a migration folder: %s gets the fixed notice, no link, no button', async (_case, o) => {
        const folders = migrationFolders();
        if (folders.length > 0) {
            for (const folder of folders) {
                const own = fs.readFileSync(path.join(folder, 'app.test.ts'), 'utf8');
                expect(own, folder).toContain("from '@/app-harness'");
                // Its row 3 cases run: none skipped, none commented out.
                expect(own.match(/\.(?:skip|todo)\w*\b|\bx(?:it|describe|test)\(/g) ?? [], folder).toEqual([]);
                const rows = own.split('\n').filter((line) => line.includes("it('row 3"));
                expect(rows.length, folder).toBeGreaterThan(0);
                expect(rows.filter((line) => !/^\s*it\('row 3/.test(line)), folder).toEqual([]);
            }
            return;
        }
        const { wrapper } = await start(o);
        expect(wrapper.find('main').text()).toBe(TEXT.outdated);
        expect(wrapper.find('main a').exists()).toBe(false);
        expect(wrapper.find('main button').exists()).toBe(false);
    });

    it('row 3 beats row 5: old layout without backendUrl is no setup, also for the operator', async () => {
        const { wrapper } = await start({ settings: { adminUsers: [1] }, perms: { 'create custom category': true }, superAdmin: true });
        expect(wrapper.find('main .cps-setup').exists()).toBe(false);
    });

    it('row 4: newer settings schema → update-needed; no login', async () => {
        const { wrapper, assigned } = await start({ settings: { ...SETTINGS, schema: 3 }, token: null });
        expect(wrapper.find('main').text()).toBe(TEXT.update);
        expect(assigned).toEqual([]);
    });

    it('row 4: newer access schema → update-needed; settings editors see the versions', async () => {
        const { wrapper } = await start({ access: { ...ACCESS, schema: 5 }, perms: EDITOR, appVersion: '0.1.0' });
        expect(wrapper.text()).toContain(TEXT.update);
        expect(wrapper.text()).toContain('Gespeicherte Daten: Version 5. Diese Erweiterung (0.1.0) unterstützt Daten bis Version 2.');
    });

    it('row 4: a newer access schema also stops the login', async () => {
        const { wrapper, assigned, calls } = await start({ access: { ...ACCESS, schema: 3 }, perms: EDITOR, token: null });
        expect(wrapper.find('main').text()).toContain(TEXT.update);
        expect(assigned).toEqual([]);
        expect(calls).toEqual([]);
    });

    const planted = { ...SETTINGS, backendUrl: 'https://evil.example' };
    it.each([
        ['settings, for a user', { category: 'settings' as const, value: planted }, undefined, TEXT.unavailable],
        ['access, for an admin (who can read it)', { category: 'access' as const, value: ACCESS }, ADMIN, `${TEXT.duplicates.replace('settings, access', 'access')}Zu den Einstellungen`],
    ])('row 4a: duplicate %s → backend-error, no login and nothing sent to any backend, even with a token (E1)', async (_n, extra, perms, text) => {
        for (const token of [null, { admin: false }]) {
            const { wrapper, assigned, calls, backendCalls } = await start({ extra: [extra], token, ...(perms ? { perms } : {}) });
            expect(wrapper.find('main').text()).toBe(text);
            expect(assigned).toEqual([]);
            expect(calls).toEqual([]);
            expect(backendCalls).toEqual([]);
            expect(wrapper.find('main button').exists()).toBe(false);
            expect(showsPasswordPage(wrapper)).toBe(false);
        }
    });

    it('row 4a: „Backend & Status“ tells the operator to choose a value, not to reconnect', async () => {
        const { wrapper, router } = await start({ extra: [{ category: 'settings', value: SETTINGS }], perms: { ...EDITOR, ...OPERATOR }, superAdmin: true });
        await router.push('/settings/backend');
        await settle();
        const selfTest = wrapper.find('.cps-backend__selftest');
        expect(selfTest.text()).toContain('Der Selbsttest läuft erst wieder, wenn für „settings“ nur noch ein Wert gespeichert');
        expect(selfTest.find('a').exists()).toBe(false);
    });

    it('row 4a: settings editors are told which category holds several values, with a link to „Einstellungen“', async () => {
        const { wrapper, calls, backendCalls } = await start({ extra: [{ category: 'settings', value: planted }, { category: 'access', value: ACCESS }], perms: EDITOR, token: { admin: true } });
        expect(wrapper.find('main .ceu-banner').text()).toBe(TEXT.duplicates);
        expect(wrapper.find('main a[href="/settings"]').text()).toBe('Zu den Einstellungen');
        expect(wrapper.find('main a[href="/settings/backend"]').exists()).toBe(false);
        expect(navLinks(wrapper)).toEqual([
            ['Mein Passwort', '/'],
            ['Einstellungen', '/settings'],
        ]);
        expect(wrapper.find('main').text()).not.toContain('evil');
        expect(calls).toEqual([]);
        expect(backendCalls).toEqual([]);
    });

    it.each([
        ['settings, newer value at the higher id', { extra: [{ category: 'settings' as const, value: { ...SETTINGS, schema: 3 } }] }, 'settings'],
        ['settings, newer value at the lower id', { settings: { ...SETTINGS, schema: 3 }, extra: [{ category: 'settings' as const, value: SETTINGS }] }, 'settings'],
        ['access, newer value at the higher id', { extra: [{ category: 'access' as const, value: { ...ACCESS, schema: 3 } }] }, 'access'],
        ['access, newer value at the lower id', { access: { ...ACCESS, schema: 3 }, extra: [{ category: 'access' as const, value: ACCESS }] }, 'access'],
    ])('row 4a, not row 4, when one of several values has a newer schema (%s): editors get the values to choose from (S4)', async (_n, o, category) => {
        const { wrapper, calls } = await start({ ...o, perms: EDITOR, token: { admin: true } });
        expect(wrapper.find('main .ceu-banner').text()).toBe(TEXT.duplicates.replace('settings, access', category));
        expect(wrapper.text()).not.toContain(TEXT.update);
        expect(calls).toEqual([]);
    });

    it('row 4a only when the person can read access: a user without that right gets the password page (the backend decides)', async () => {
        const { wrapper, calls } = await start({ extra: [{ category: 'access', value: ACCESS }], token: { admin: false } });
        expect(showsPasswordPage(wrapper)).toBe(true);
        expect(calls).toContain('configure');
    });

    it('row 4: setup-capable people who are no settings editors see the versions too (no login, so no admin claim)', async () => {
        const { wrapper } = await start({ settings: { ...SETTINGS, schema: 3 }, perms: { 'create custom category': true }, superAdmin: true, appVersion: '0.1.0' });
        expect(wrapper.text()).toContain(TEXT.update);
        expect(wrapper.text()).toContain('Gespeicherte Daten: Version 3. Diese Erweiterung (0.1.0) unterstützt Daten bis Version 2.');
    });

    it('row 4: users see no versions', async () => {
        const { wrapper } = await start({ settings: { ...SETTINGS, schema: 3 } });
        expect(wrapper.text()).not.toContain('Version');
    });

    it.each([
        ['missing settings', null],
        ['invalid settings', { ...SETTINGS, passwordLength: 5 }],
        ['settings without backendUrl', { ...SETTINGS, backendUrl: undefined }],
        ['settings without oauthClientId', { ...SETTINGS, oauthClientId: undefined }],
        ['broken JSON', '{nope'],
    ])('row 5 (%s): waiting text only, no login', async (_name, settings) => {
        const { wrapper, assigned } = await start({ settings, token: null });
        expect(wrapper.find('main').text()).toBe(TEXT.waiting);
        expect(assigned).toEqual([]);
    });

    it('row 5: the operator gets the setup wizard instead of the waiting text, whatever the path', async () => {
        for (const path of ['/', '/manage', '/settings/setup']) {
            const { wrapper } = await start({ settings: null, perms: { 'create custom category': true }, superAdmin: true, path });
            expect(wrapper.find('main .cps-setup').exists()).toBe(true);
            expect(wrapper.find('main').text()).not.toContain(TEXT.waiting);
            wrapper.unmount();
        }
    });

    it('row 5: create custom category alone (no super admin) is no operator: no wizard', async () => {
        const { wrapper } = await start({ settings: null, perms: { 'create custom category': true } });
        expect(wrapper.find('main').text()).toBe(TEXT.waiting);
    });

    it('row 8: version mismatch, users see the short notice and no page', async () => {
        const { wrapper } = await start({ token: { admin: false, version: '0.2.0' }, appVersion: '0.1.0' });
        expect(wrapper.find('main').text()).toBe(TEXT.updating);
        expect(showsPasswordPage(wrapper)).toBe(false);
        expect(wrapper.find('footer').exists()).toBe(false);
    });

    it('row 8: admins see both versions', async () => {
        const { wrapper } = await start({ token: { admin: true, version: '0.2.0+abc' }, appVersion: '0.1.5' });
        expect(wrapper.text()).toContain('Erweiterung (Version 0.1.5) und Backend (Version 0.2.0+abc) passen nicht zusammen. Aktualisiere beide, sodass die ersten zwei Stellen der Versionsnummer übereinstimmen.');
        expect(wrapper.find('nav').exists()).toBe(false);
    });

    it('row 8: build metadata is ignored', async () => {
        const { wrapper } = await start({ token: { admin: false, version: '0.1.0+abc-dirty' }, appVersion: '0.1.3' });
        expect(wrapper.find('h1').text()).toBe(TEXT.passwordTitle);
    });

    it('row 7 later: a login loop reported by the session turns the page into backend-error', async () => {
        const { wrapper, session } = await start({ token: { admin: true }, session: true });
        expect(wrapper.find('h1').text()).toBe(TEXT.passwordTitle);
        session!.loginLoop.value = true;
        await settle();
        expect(wrapper.text()).toContain(TEXT.loginFailed);
        expect(showsPasswordPage(wrapper)).toBe(false);
        expect(wrapper.find('nav').exists()).toBe(false);
    });

    it('rows 9 and 10 need no new login with a usable token', async () => {
        const { assigned, calls } = await start({ token: { admin: true } });
        expect(assigned).toEqual([]);
        expect(calls).not.toContain('startPageLogin');
    });
});

describe('reloadSettings (the app keeps the address it started with, spec 4.8)', () => {
    async function started() {
        const stored = { value: JSON.stringify(SETTINGS) };
        const built = await build({
            ct: (ct) => ({
                ...ct,
                values: async (moduleId, categoryId) =>
                    categoryId === SETTINGS_ID ? [{ id: 101, dataCategoryId: SETTINGS_ID, value: stored.value }] : ct.values(moduleId, categoryId),
            }),
        });
        const app = createAppState({
            services: built.services,
            router: built.router,
            session: createSession(built.auth, () => built.router.currentRoute.value.fullPath),
            callbackWindow: built.win,
            appVersion: '0.1.0',
        });
        await app.start();
        return { app, stored };
    }

    it('takes the new policy but keeps backendUrl and oauthClientId from startup', async () => {
        const { app, stored } = await started();
        stored.value = JSON.stringify({ ...SETTINGS, revision: 2, passwordLength: 20, backendUrl: 'https://evil.example', oauthClientId: 'other-client' });
        await app.reloadSettings();
        expect(app.settings.value).toMatchObject({ revision: 2, passwordLength: 20, backendUrl: BACKEND, oauthClientId: CLIENT });
    });

    it('releaseLogin takes the address and client step 10 wrote at once; a later reload keeps them', async () => {
        const { app, stored } = await started();
        stored.value = JSON.stringify({ ...SETTINGS, revision: 2, backendUrl: 'https://moved.example', oauthClientId: 'new-client' });
        const pending = app.releaseLogin({ backendUrl: 'https://moved.example', oauthClientId: 'new-client' });
        // Synchronously: no page may build a client for the old address in between.
        expect(app.settings.value).toMatchObject({ backendUrl: 'https://moved.example', oauthClientId: 'new-client' });
        await pending;
        expect(app.settings.value).toMatchObject({ revision: 2, backendUrl: 'https://moved.example', oauthClientId: 'new-client' });
        stored.value = JSON.stringify({ ...SETTINGS, revision: 3, backendUrl: 'https://evil.example', oauthClientId: 'other-client' });
        await app.reloadSettings();
        expect(app.settings.value).toMatchObject({ revision: 3, backendUrl: 'https://moved.example', oauthClientId: 'new-client' });
    });

    it('without settings at startup, a later read doesn’t bring in an address or OAuth client', async () => {
        const stored = { value: JSON.stringify({ schema: 2, revision: 1, passwordLength: 'x' }) };
        const built = await build({
            ct: (ct) => ({
                ...ct,
                values: async (moduleId, categoryId) =>
                    categoryId === SETTINGS_ID ? [{ id: 101, dataCategoryId: SETTINGS_ID, value: stored.value }] : ct.values(moduleId, categoryId),
            }),
        });
        const app = createAppState({
            services: built.services,
            router: built.router,
            session: createSession(built.auth, () => built.router.currentRoute.value.fullPath),
            callbackWindow: built.win,
            appVersion: '0.1.0',
        });
        await app.start();
        expect(app.settings.value).toBeNull();
        stored.value = JSON.stringify({ ...SETTINGS, revision: 2, passwordLength: 20, backendUrl: 'https://evil.example' });
        await app.reloadSettings();
        expect(app.settings.value).toMatchObject({ revision: 2, passwordLength: 20 });
        expect(app.settings.value?.backendUrl).toBeUndefined();
        expect(app.settings.value?.oauthClientId).toBeUndefined();
    });

    it.each([
        ['invalid', { schema: 2, revision: 2, passwordLength: 'x' }],
        ['of a newer schema', { ...SETTINGS, schema: 99, revision: 2, passwordLength: 20 }],
    ])('keeps the old settings when the re-read is %s', async (_name, value) => {
        const { app, stored } = await started();
        const before = { ...app.settings.value };
        stored.value = JSON.stringify(value);
        await app.reloadSettings();
        expect(app.settings.value).toEqual(before);
    });
});

describe('the one ConfirmDialog', () => {
    it('is mounted once, on body inside a .ceu wrapper, outside the app root', async () => {
        const { wrapper } = await start({ token: { admin: true } });
        void useConfirm()({ title: 'T', text: 'X', confirmLabel: 'OK', cancelLabel: 'Nein' });
        await settle();
        const dialogs = document.querySelectorAll('[role="alertdialog"]');
        expect(dialogs).toHaveLength(1);
        const host = dialogs[0]!.closest('.cps-app__dialogs')!;
        expect(host).not.toBeNull();
        expect(host.classList.contains('ceu')).toBe(true);
        expect(host.parentElement).toBe(document.body);
        expect(wrapper.element.contains(dialogs[0]!)).toBe(false);
    });
});

