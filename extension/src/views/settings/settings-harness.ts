/**
 * Test harness for the settings pages (imported by their tests only): the whole app with the real `Auth`, session and
 * store over the fake ChurchTools (values really stored, rights really checked) and the fake backend. Only the
 * browser (storage, popup, clock) is faked.
 */
import { flushPromises, mount, type DOMWrapper, type VueWrapper } from '@vue/test-utils';
import { vi } from 'vitest';
import { nextTick } from 'vue';
import { createMemoryHistory, type Router } from 'vue-router';
import App from '../../App.vue';
import { SERVICES_KEY, type Services } from '../../app/services';
import { createSession } from '../../app/useSession';
import type { BackendApi, SelfTestResult } from '../../backend/api';
import { Auth, CALLBACK_WINDOW_KEY, POPUP_MESSAGE, TOKEN_KEY, type AuthEnv, type CallbackWindow, type MessageLike, type PopupLike } from '../../backend/auth';
import { backendBase } from '../../backend/http';
import { BackendProblem } from '../../backend/problems';
import { ChurchToolsKv, CtHttpError, type CtApi, type CtValue, type Permissions } from 'ct-utils';
import { createFakeBackend } from '../../dev/fake-backend';
import { createFakeChurchTools, type FakeCtSeed, type FakeGroup } from 'ct-utils/testing';
import { withOwnDataLevel } from '../../dev/fake-own-data';
import { createAppI18n, type Language } from '../../i18n';
import { createAppRouter } from '../../router';
import { ExtensionStore } from '../../store/repository';
import { answerConfirm } from 'ct-extension-utils';

export const ORIGIN = 'https://ct.example';
export const BACKEND = 'https://pw.example';
export const NOW = 1_800_000_000_000;
export const ME = 1;
export const SETTINGS_ID = 11;
export const ACCESS_ID = 12;
/** Only with `categories` (setup tests): the other two categories of the module. */
export const ENCRYPTION_ID = 13;
export const STORE_ID = 14;
/** Only with `categories` (migration tests): the old layout's marker category. */
export const SETUP_COMPLETED_ID = 15;
export const SETTINGS_VALUE_ID = 101;
export const ACCESS_VALUE_ID = 102;

export const SETTINGS = {
    schema: 2,
    revision: 4,
    requirePasswordForPasswordChange: true,
    allowCustomPassword: false,
    passwordLength: 16,
    backendUrl: BACKEND,
    oauthClientId: 'oauth-client-1',
};

export const ACCESS = {
    schema: 2,
    revision: 1,
    groups: {
        users: { groupId: 40, createdBySetup: true },
        admins: { groupId: 41, createdBySetup: true },
    },
    machineClients: [] as unknown[],
};

export interface HarnessOptions {
    path: string;
    /** The token's admin flag (the login answer); default true. */
    admin?: boolean;
    /** `edit custom data` (and create/delete) on these categories; default both. */
    edit?: ('settings' | 'access')[];
    /** `view custom data` on `access`; default true. */
    viewAccess?: boolean;
    /** A ChurchTools super admin who also holds `view` and `create custom category` (W3). */
    operator?: boolean;
    /** The stored settings: an object (JSON-encoded) or raw text. */
    settings?: unknown;
    access?: unknown;
    /** Replaces the fake backend's self-test. */
    selfTest?: BackendApi['selfTest'];
    /** ChurchTools groups (default none) and the ones the person has "view group" on. */
    groups?: FakeGroup[];
    viewGroupIds?: number[];
    /** More persons than the logged-in one (ME, „Anna Admin“). */
    persons?: FakeCtSeed['persons'];
    /** The extension's version (default 0.1.0) and the backend's from the login answer (default 0.1.0). */
    appVersion?: string;
    backendVersion?: string;
    /** Stands in for `location.reload()`. */
    reloadPage?: () => void;
    /** More values stored next to `settings` and `access` (duplicates, E1), with value ids from 301. */
    extra?: { category: 'settings' | 'access'; value: unknown }[];
    /** Withholds `delete custom data` (the other rights stay). */
    noDelete?: boolean;
    /** Every delete of a value fails (ChurchTools answers 500). */
    failDelete?: boolean;
    /** The categories that exist (default `settings` and `access`); setup tests leave some out. */
    categories?: ('settings' | 'access' | 'encryptionSettings' | 'passwordStore' | 'setupCompleted')[];
    /** More stored values in any category (e.g. `passwordStore` entries, the old `setupCompleted` marker), with value ids from 401. */
    values?: { categoryId: number; value: unknown }[];
    /** A stored `publicKey` in `encryptionSettings` (needs that category). */
    publicKey?: string;
    /** The backend is in setup mode (`GET /v1/setup` answers); default configured (`409`). */
    backendUnconfigured?: boolean;
    /** Replaces the fake backend's `getSetup`. */
    getSetup?: BackendApi['getSetup'];
    /** The app's language (default `de`). */
    language?: Language;
    /** Roles of the seeded groups (rights are granted to roles). */
    groupRoles?: FakeCtSeed['groupRoles'];
    /** Statuses, departments and campuses for new persons (default: two statuses, one department, one campus). */
    masterdata?: FakeCtSeed['masterdata'];
    statusSecurityLevels?: FakeCtSeed['statusSecurityLevels'];
    /** More ChurchTools super admins (persons from `persons`) besides the operator. */
    superAdmins?: number[];
    /** ChurchTools has switched the AJAX API off: `setPersonPassword` fails. */
    ajaxDisabled?: boolean;
    /** The service user's login the fake backend's `POST /v1/setup` accepts. */
    setupLogin?: { serviceLogin: string; servicePassword: string };
    /** Replaces the fake backend's `postSetup`. */
    postSetup?: BackendApi['postSetup'];
    /** The role in the stored token of the configured backend (default `admin`). */
    startupAdmin?: boolean;
    /** The login popup opens and hands over a valid code (default: the popup is blocked). */
    popupLogin?: boolean;
    /** The ChurchTools base URL the app sees (default `ORIGIN`). */
    ctBaseUrl?: string;
    /** Replaces the rights built from `edit`, `viewAccess`, `operator` and `noDelete`. */
    permissions?: Permissions;
    /** OAuth clients ChurchTools has (default none), e.g. the one of the stored settings. */
    oauthClients?: FakeCtSeed['oauthClients'];
}

const mounted: VueWrapper[] = [];

/** For `afterEach`. */
export function cleanup(): void {
    while (mounted.length) mounted.pop()!.unmount();
    answerConfirm({ confirmed: false });
    document.body.innerHTML = '';
    vi.restoreAllMocks();
}

/** The browser storage handed to `Auth`; `writes` lists every `setItem` since the harness seeded it. */
class MemoryStorage {
    map = new Map<string, string>();
    writes: { key: string; value: string }[] = [];
    getItem(k: string) {
        return this.map.has(k) ? this.map.get(k)! : null;
    }
    setItem(k: string, v: string) {
        this.writes.push({ key: k, value: String(v) });
        this.map.set(k, String(v));
    }
    removeItem(k: string) {
        this.map.delete(k);
    }
}

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
const jwt = (sub: number) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: String(sub) })}.c2ln`;

export function permissions(o: Pick<HarnessOptions, 'edit' | 'viewAccess' | 'operator' | 'noDelete'>): Permissions {
    const edit = (o.edit ?? ['settings', 'access']).map((c) => (c === 'settings' ? SETTINGS_ID : ACCESS_ID));
    const view = o.viewAccess === false ? [SETTINGS_ID] : [SETTINGS_ID, ACCESS_ID];
    return {
        view: true,
        'create custom category': o.operator ?? false,
        'view custom category': view,
        'edit custom category': [],
        'delete custom category': [],
        'view custom data': view,
        'create custom data': edit,
        'edit custom data': edit,
        'delete custom data': o.noDelete ? [] : edit,
    };
}

/** The token belongs to the backend of the stored settings (so an odd stored address still starts logged in). */
const startupUrl = (settings: unknown): string =>
    typeof settings === 'object' && settings !== null && typeof (settings as { backendUrl?: unknown }).backendUrl === 'string' ? (settings as { backendUrl: string }).backendUrl : BACKEND;

const encode = (value: unknown): string => (typeof value === 'string' ? value : JSON.stringify(value));

export async function start(o: HarnessOptions) {
    const settings = o.settings === undefined ? SETTINGS : o.settings;
    const access = o.access === undefined ? ACCESS : o.access;
    // `settings: null`: no settings value at all (a fresh instance).
    const values: CtValue[] = settings === null ? [] : [{ id: SETTINGS_VALUE_ID, dataCategoryId: SETTINGS_ID, value: encode(settings) }];
    if (o.publicKey !== undefined) values.push({ id: 201, dataCategoryId: ENCRYPTION_ID, value: JSON.stringify({ publicKey: o.publicKey }) });
    if (access !== null) values.push({ id: ACCESS_VALUE_ID, dataCategoryId: ACCESS_ID, value: encode(access) });
    (o.extra ?? []).forEach((x, i) => values.push({ id: 301 + i, dataCategoryId: x.category === 'settings' ? SETTINGS_ID : ACCESS_ID, value: encode(x.value) }));
    (o.values ?? []).forEach((x, i) => values.push({ id: 401 + i, dataCategoryId: x.categoryId, value: encode(x.value) }));
    const fakeCt = withOwnDataLevel(
        createFakeChurchTools({
            moduleKey: 'ctpassstore',
            moduleId: 7,
            currentPersonId: ME,
            persons: [{ id: ME, firstName: 'Anna', lastName: 'Admin' }, ...(o.persons ?? [])],
            groups: o.groups ?? [],
            viewGroupIds: o.viewGroupIds ?? [],
            ...(o.groupRoles ? { groupRoles: o.groupRoles } : {}),
            categories: [
                { id: SETTINGS_ID, name: 'settings', shorty: 'settings' },
                { id: ACCESS_ID, name: 'access', shorty: 'access' },
                { id: ENCRYPTION_ID, name: 'encryptionSettings', shorty: 'eSett' },
                { id: STORE_ID, name: 'passwordStore', shorty: 'pwdSt' },
                { id: SETUP_COMPLETED_ID, name: 'setupCompleted', shorty: 'setC' },
            ].filter((c) => (o.categories ?? ['settings', 'access']).includes(c.name as 'settings')),
            values,
            permissions: o.permissions ?? permissions(o),
            ...(o.operator || o.superAdmins ? { superAdminIds: [...(o.operator ? [ME] : []), ...(o.superAdmins ?? [])] } : {}),
            ...(o.masterdata ? { masterdata: o.masterdata } : {}),
            ...(o.statusSecurityLevels ? { statusSecurityLevels: o.statusSecurityLevels } : {}),
            ...(o.ajaxDisabled ? { ajaxDisabled: true } : {}),
            ...(o.oauthClients ? { oauthClients: o.oauthClients } : {}),
        }),
        1, // every status shows its persons their own login name
    );
    const reads = { settings: 0, access: 0 };
    const writes: { categoryId: number; value: string }[] = [];
    const ct: CtApi = {
        ...fakeCt,
        values: (moduleId, categoryId) => {
            if (categoryId === SETTINGS_ID) reads.settings++;
            if (categoryId === ACCESS_ID) reads.access++;
            return fakeCt.values(moduleId, categoryId);
        },
        updateValue: (moduleId, categoryId, valueId, value) => (writes.push({ categoryId, value }), fakeCt.updateValue(moduleId, categoryId, valueId, value)),
        createValue: (moduleId, categoryId, value) => (writes.push({ categoryId, value }), fakeCt.createValue(moduleId, categoryId, value)),
        deleteValue: (moduleId, categoryId, valueId) => (o.failDelete ? Promise.reject(new CtHttpError(500, 'boom')) : fakeCt.deleteValue(moduleId, categoryId, valueId)),
    };
    const admin = o.admin ?? true;
    const popupCodes = ['popup-code-1', 'popup-code-2', 'popup-code-3'];
    const fakeBackend = createFakeBackend({
        personId: ME,
        admin,
        ctOrigin: ORIGIN,
        version: '0.1.0',
        validCodes: ['valid-code', ...popupCodes],
        ...(o.backendUnconfigured ? { unconfigured: true } : {}),
        ...(o.setupLogin ? { serviceUser: o.setupLogin } : {}),
    });
    /** The `write` argument of each self-test call. */
    const selfTests: (boolean | undefined)[] = [];
    const backend: BackendApi = {
        ...fakeBackend,
        selfTest: (write) => (selfTests.push(write), (o.selfTest ?? fakeBackend.selfTest)(write)),
        getSetup: () => (o.getSetup ?? fakeBackend.getSetup)(),
        // Looked up at call time, so a test can spy on `fakeBackend.postSetup` and `login`.
        postSetup: (body) => (o.postSetup ?? fakeBackend.postSetup)(body),
        login: (code, verifier, redirectUri) => fakeBackend.login(code, verifier, redirectUri),
    };

    const storage = new MemoryStorage();
    /** The `message` listener `Auth` added for a popup login, and the popups opened. */
    let onMessage: ((event: MessageLike) => void) | null = null;
    const popups: string[] = [];
    const openPopup = (): PopupLike | null => {
        if (!o.popupLogin) return null;
        const popup: PopupLike & { closed: boolean } = {
            closed: false,
            close: () => void (popup.closed = true),
            location: {
                // ChurchTools' authorize page logs the person in and the callback posts the code back to the opener.
                replace: (url: string) => {
                    popups.push(url);
                    const state = new URL(url).searchParams.get('state');
                    const code = popupCodes.shift() ?? 'no-code-left';
                    setTimeout(() => onMessage?.({ origin: ORIGIN, source: popup, data: { type: POPUP_MESSAGE, state, code } }), 0);
                },
            },
        };
        return popup;
    };
    const env: AuthEnv = {
        origin: ORIGIN,
        instanceBaseUrl: ORIGIN,
        redirectPath: '/ccm/ctpassstore/auth/callback',
        storage: () => storage,
        assign: () => undefined,
        open: openPopup,
        listen: (handler) => {
            onMessage = handler;
            return () => void (onMessage === handler && (onMessage = null));
        },
        every: () => () => undefined,
        now: () => NOW,
    };
    storage.setItem(
        TOKEN_KEY,
        JSON.stringify({ accessToken: jwt(ME), expiresAt: NOW + 600_000, admin: o.startupAdmin ?? admin, version: o.backendVersion ?? '0.1.0', backend: backendBase(startupUrl(settings)), person: ME }),
    );
    storage.writes = [];
    const router: Router = createAppRouter(createMemoryHistory());
    const auth = new Auth(() => backend, env);
    const session = createSession(auth, () => router.currentRoute.value.fullPath);
    const store = new ExtensionStore(new ChurchToolsKv(ct, 'ctpassstore'));
    /** Reads through the store, whatever ChurchTools answers (a category the person can't see is never listed). */
    const storeReads = { settings: 0, access: 0 };
    const readSettings = store.readSettings.bind(store);
    const readAccess = store.readAccess.bind(store);
    store.readSettings = () => (storeReads.settings++, readSettings());
    store.readAccess = () => (storeReads.access++, readAccess());
    /** Every address a backend API was asked for (only the configured one may ever get the token). */
    const backendUrls: string[] = [];
    const services: Services = {
        session,
        ct,
        store,
        auth,
        // Like the real backend: `GET /v1/test` needs the token, and `Auth` gives it only to the configured address.
        backend: (url) => (backendUrls.push(url), { ...backend, selfTest: (write) => (auth.tokenFor(url) === null ? (selfTests.push(write), Promise.reject(new BackendProblem('missing-token', 401))) : backend.selfTest(write)) }),
        language: o.language ?? 'de',
        appVersion: o.appVersion ?? '0.1.0',
        ctBaseUrl: o.ctBaseUrl ?? ORIGIN,
        ...(o.reloadPage ? { reloadPage: o.reloadPage } : {}),
    };
    const win: CallbackWindow = { opener: null, origin: ORIGIN, close: vi.fn() };
    await router.push(o.path);
    const mountApp = (appRouter: Router): VueWrapper => {
        const app = mount(App, {
            attachTo: document.body,
            global: { plugins: [appRouter, createAppI18n(o.language ?? 'de')], provide: { [SERVICES_KEY as symbol]: services, [CALLBACK_WINDOW_KEY as symbol]: win } },
        });
        mounted.push(app);
        return app;
    };
    const wrapper = mountApp(router);
    await settle();
    /**
     * A page reload: the app is unmounted and mounted again (new router, new app state, everything in memory gone)
     * over the same ChurchTools and browser storage. Returns the new wrapper.
     */
    const remount = async (path = o.path): Promise<VueWrapper> => {
        while (mounted.length) mounted.pop()!.unmount();
        const next = createAppRouter(createMemoryHistory());
        await next.push(path);
        const app = mountApp(next);
        await settle();
        return app;
    };
    /** The stored settings value as JSON (what ChurchTools holds now). */
    const stored = async (): Promise<Record<string, unknown>> => {
        const list = await fakeCt.values(7, SETTINGS_ID);
        return JSON.parse(list.find((x) => x.id === SETTINGS_VALUE_ID)!.value) as Record<string, unknown>;
    };
    /** Another tab (or person) saves meanwhile. */
    const changeElsewhere = async (change: Record<string, unknown>): Promise<void> => {
        const current = await stored();
        await fakeCt.updateValue(7, SETTINGS_ID, SETTINGS_VALUE_ID, JSON.stringify({ ...current, ...change, revision: (current.revision as number) + 1 }));
    };
    /**
     * Replaces the stored settings as they are (no revision raised). An invalid value at startup is `setup-needed`
     * and no settings page shows, so tests that need one start valid, replace it, then open the page.
     */
    const replaceStored = async (value: unknown): Promise<void> => {
        await fakeCt.updateValue(7, SETTINGS_ID, SETTINGS_VALUE_ID, encode(value));
    };
    /** Replaces the stored settings, then opens `path` (from another page, so the page mounts fresh). */
    const openWith = async (value: unknown, path: string): Promise<void> => {
        await replaceStored(value);
        await router.push(path);
        await settle();
    };
    /** Like `openWith`, for a person who may not write: ChurchTools simply answers with this value from now on. */
    const openServed = async (value: unknown, path: string): Promise<void> => {
        const real = ct.values;
        ct.values = async (moduleId, categoryId) => (await real(moduleId, categoryId)).map((v) => (categoryId === SETTINGS_ID ? { ...v, value: encode(value) } : v));
        await router.push(path);
        await settle();
    };
    /** Deletes the stored settings value (nothing stored any more). */
    const removeStored = async (): Promise<void> => {
        await fakeCt.deleteValue(7, SETTINGS_ID, SETTINGS_VALUE_ID);
    };
    /** The stored access value as JSON. */
    const storedAccess = async (): Promise<Record<string, unknown>> => {
        const list = await fakeCt.values(7, ACCESS_ID);
        return JSON.parse(list.find((x) => x.id === ACCESS_VALUE_ID)!.value) as Record<string, unknown>;
    };
    /** Another tab (or person) saves `access` meanwhile (revision raised). */
    const changeAccessElsewhere = async (change: Record<string, unknown>): Promise<void> => {
        const current = await storedAccess();
        await fakeCt.updateValue(7, ACCESS_ID, ACCESS_VALUE_ID, JSON.stringify({ ...current, ...change, revision: (current.revision as number) + 1 }));
    };
    /** Replaces the stored access value as it is (no revision raised). */
    const replaceAccess = async (value: unknown): Promise<void> => {
        await fakeCt.updateValue(7, ACCESS_ID, ACCESS_VALUE_ID, encode(value));
    };
    /** Another value appears next to the stored one (a duplicate, E1); returns its value id. */
    const plant = async (category: 'settings' | 'access', value: unknown): Promise<number> => (await fakeCt.createValue(7, category === 'settings' ? SETTINGS_ID : ACCESS_ID, encode(value))).id;
    /** Every stored value of a category (id and parsed JSON, or the raw text if it isn't JSON). */
    const all = async (category: 'settings' | 'access'): Promise<{ id: number; value: unknown }[]> =>
        (await fakeCt.values(7, category === 'settings' ? SETTINGS_ID : ACCESS_ID)).map((x) => {
            try {
                return { id: x.id, value: JSON.parse(x.value) as unknown };
            } catch {
                return { id: x.id, value: x.value };
            }
        });
    return { fakeBackend, authStorage: storage, popups, remount, plant, all, session, auth, backendUrls, storedAccess, changeAccessElsewhere, replaceAccess, removeStored, wrapper, router, fakeCt, ct, store, reads, storeReads, writes, selfTests, stored, changeElsewhere, replaceStored, openWith, openServed };
}

export async function settle(): Promise<void> {
    for (let i = 0; i < 10; i++) {
        await flushPromises();
        await new Promise((resolve) => setTimeout(resolve, 0));
        await nextTick();
    }
}

export const button = (w: VueWrapper, text: string): DOMWrapper<HTMLButtonElement> | undefined => w.findAll('button').find((b) => b.text() === text);

export async function click(w: VueWrapper, text: string): Promise<void> {
    const b = button(w, text);
    if (!b) throw new Error(`No button „${text}“ in: ${w.text()}`);
    b.element.click();
    await settle();
}

export const dialog = (): HTMLElement | null => document.querySelector<HTMLElement>('.ceu-confirm__dialog');

export async function answer(label: string): Promise<void> {
    const b = [...(dialog()?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find((x) => x.textContent?.trim() === label);
    if (!b) throw new Error(`No dialog button „${label}“`);
    b.click();
    await settle();
}

export type SelfTestTests = SelfTestResult['tests'];
