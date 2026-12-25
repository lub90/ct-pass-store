/**
 * Test harness for the app layer (imported by tests only): the whole app with the real `Auth` and the real
 * `ExtensionStore` over the fake ChurchTools, and the fake backend; only the browser is faked. Used by `app.test.ts`
 * and by the app-level tests of a migration folder.
 */
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { vi } from 'vitest';
import { nextTick } from 'vue';
import { createMemoryHistory, type Router } from 'vue-router';
import App from './App.vue';
import { SERVICES_KEY, type Services } from './app/services';
import { createSession } from './app/useSession';
import type { BackendApi } from './backend/api';
import { Auth, CALLBACK_WINDOW_KEY, TOKEN_KEY, type AuthEnv, type CallbackWindow } from './backend/auth';
import { backendBase } from './backend/http';
import { ChurchToolsKv, type CtApi, type Permissions } from 'ct-utils';
import { createFakeBackend, type FakeBackendOptions } from './dev/fake-backend';
import { createFakeChurchTools } from 'ct-utils/testing';
import { withOwnDataLevel } from './dev/fake-own-data';
import { createAppI18n } from './i18n';
import { createAppRouter } from './router';
import { ExtensionStore } from './store/repository';
import { answerConfirm } from 'ct-extension-utils';

export const ORIGIN = 'https://ct.example';
export const BACKEND = 'https://pw.example';
export const CLIENT = 'oauth-client-1';
export const NOW = 1_800_000_000_000;
export const ME = 1;
export const SETTINGS_ID = 11;
export const ACCESS_ID = 12;

export const SETTINGS = { schema: 2, revision: 1, requirePasswordForPasswordChange: false, allowCustomPassword: true, passwordLength: 16, backendUrl: BACKEND, oauthClientId: CLIENT };
export const ACCESS = { schema: 2, revision: 1, groups: { users: { groupId: 1, createdBySetup: true }, admins: { groupId: 2, createdBySetup: true } }, machineClients: [] };

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
const jwt = (sub: number) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: String(sub) })}.c2ln`;

class MemoryStorage {
    map = new Map<string, string>();
    getItem(k: string) {
        return this.map.has(k) ? this.map.get(k)! : null;
    }
    setItem(k: string, v: string) {
        this.map.set(k, String(v));
    }
    removeItem(k: string) {
        this.map.delete(k);
    }
}

export interface Options {
    path?: string;
    /** `null`: nobody logged in to ChurchTools. */
    person?: number | null;
    perms?: Partial<Permissions>;
    /** The person is a ChurchTools super admin (with `create custom category` too, they are the operator). */
    superAdmin?: boolean;
    /** Raw stored value of `settings`; `null` = none stored. */
    settings?: unknown;
    access?: unknown;
    setupCompletedCategory?: boolean;
    /** More values stored next to `settings` and `access` (duplicates, E1), with value ids from 201. */
    extra?: { category: 'settings' | 'access'; value: unknown }[];
    /** A usable stored token (role and version from the login answer); `null` = none. */
    token?: { admin: boolean; version?: string; person?: number } | null;
    appVersion?: string;
    backend?: FakeBackendOptions;
    /** Replaces the backend's login (e.g. unreachable). */
    login?: BackendApi['login'];
    opener?: CallbackWindow['opener'];
    /** Replaces ChurchTools for the app and the store; `router` is the app's router. */
    ct?: (ct: CtApi, router: Router) => CtApi;
    /** Replaces ChurchTools only where the app asks it directly (whoami, rights, module, categories), not in the store. */
    appCt?: (ct: CtApi) => CtApi;
    /** Extra sessionStorage entries before startup. */
    storage?: Record<string, string>;
    /** sessionStorage can't be used (private mode, blocked). */
    noStorage?: boolean;
    /** Put a session into the services, so the test can drive it. */
    session?: boolean;
}

const mounted: VueWrapper[] = [];
/** Unmounts what `start` mounted and resets the dialog; tests call it in `afterEach`. */
export function cleanup(): void {
    while (mounted.length) mounted.pop()!.unmount();
    answerConfirm({ confirmed: false });
    document.body.innerHTML = '';
}

const userPerms = (p: Partial<Permissions> = {}): Permissions => ({
    view: true,
    'create custom category': false,
    'view custom category': [SETTINGS_ID, ACCESS_ID],
    'edit custom category': [],
    'delete custom category': [],
    'view custom data': [SETTINGS_ID],
    'create custom data': [],
    'edit custom data': [],
    'delete custom data': [],
    ...p,
});
/** What an operator holds in the module besides being a super admin (W3). */
export const OPERATOR: Partial<Permissions> = { 'create custom category': true };
export const EDITOR: Partial<Permissions> = { 'view custom data': [SETTINGS_ID, ACCESS_ID], 'edit custom data': [SETTINGS_ID, ACCESS_ID] };

/** Everything the app gets from outside; `start` mounts it. */
export async function build(o: Options = {}) {
    const raw = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));
    const values = [];
    const settings = o.settings === undefined ? SETTINGS : o.settings;
    const access = o.access === undefined ? ACCESS : o.access;
    if (settings !== null) values.push({ id: 101, dataCategoryId: SETTINGS_ID, value: raw(settings) });
    if (access !== null) values.push({ id: 102, dataCategoryId: ACCESS_ID, value: raw(access) });
    (o.extra ?? []).forEach((x, i) => values.push({ id: 201 + i, dataCategoryId: x.category === 'settings' ? SETTINGS_ID : ACCESS_ID, value: raw(x.value) }));
    const categories = [
        { id: SETTINGS_ID, name: 'settings', shorty: 'settings' },
        { id: ACCESS_ID, name: 'access', shorty: 'access' },
    ];
    if (o.setupCompletedCategory) categories.push({ id: 14, name: 'setupCompleted', shorty: 'setupcompleted' });
    const perms = userPerms(o.perms);
    if (o.setupCompletedCategory) perms['view custom category'] = [...perms['view custom category'], 14];
    const fakeCt = withOwnDataLevel(
        createFakeChurchTools({
            moduleKey: 'ctpassstore',
            moduleId: 7,
            currentPersonId: o.person === undefined ? ME : o.person,
            persons: [{ id: ME, firstName: 'Anna', lastName: 'Admin' }],
            groups: [],
            categories,
            values,
            permissions: perms,
            ...(o.superAdmin ? { superAdminIds: [ME] } : {}),
        }),
    );
    const router: Router = createAppRouter(createMemoryHistory());
    const ct = o.ct ? o.ct(fakeCt, router) : fakeCt;

    const storage = new MemoryStorage();
    for (const [key, value] of Object.entries(o.storage ?? {})) storage.setItem(key, value);
    const assigned: string[] = [];
    const env: AuthEnv = {
        origin: ORIGIN,
        instanceBaseUrl: ORIGIN,
        redirectPath: '/ccm/ctpassstore/auth/callback',
        storage: () => (o.noStorage ? null : storage),
        assign: (url) => void assigned.push(url),
        open: () => null,
        listen: () => () => undefined,
        every: () => () => undefined,
        now: () => NOW,
    };
    const token = o.token === undefined ? { admin: false } : o.token;
    if (token) {
        const person = token.person ?? ME;
        storage.setItem(
            TOKEN_KEY,
            JSON.stringify({ accessToken: jwt(person), expiresAt: NOW + 600_000, admin: token.admin, version: token.version ?? '0.1.0', backend: backendBase(BACKEND), person }),
        );
    }
    const fakeBackend = createFakeBackend({ personId: ME, ctOrigin: ORIGIN, validCodes: ['good-code'], version: '0.1.2+abc', ...o.backend });
    const plainApi: BackendApi = o.login ? { ...fakeBackend, login: o.login } : fakeBackend;
    /** Every backend API call (name), whichever page or step makes it. */
    const backendCalls: string[] = [];
    const backendApi = new Proxy(plainApi, {
        get: (target, name, receiver) => {
            const member = Reflect.get(target, name, receiver) as unknown;
            return typeof member === 'function' ? (...args: unknown[]) => (backendCalls.push(String(name)), (member as (...a: unknown[]) => unknown).apply(target, args)) : member;
        },
    });
    const auth = new Auth(() => backendApi, env);
    const calls: string[] = [];
    for (const name of ['configure', 'bindPerson', 'startPageLogin', 'completePageLogin', 'recentPageLogin'] as const) {
        const original = auth[name].bind(auth) as (...args: unknown[]) => unknown;
        vi.spyOn(auth, name).mockImplementation(((...args: unknown[]) => {
            calls.push(name);
            return original(...args);
        }) as never);
    }
    const session = o.session ? createSession(auth, () => router.currentRoute.value.fullPath) : null;
    const services: Services = {
        ...(session ? { session } : {}),
        ct: o.appCt ? o.appCt(ct) : ct,
        store: new ExtensionStore(new ChurchToolsKv(ct, 'ctpassstore')),
        auth,
        backend: () => backendApi,
        language: 'de',
        appVersion: o.appVersion ?? '0.1.0',
    };
    const win: CallbackWindow = { opener: o.opener ?? null, origin: ORIGIN, close: vi.fn() };
    await router.push(o.path ?? '/');
    return { router, auth, storage, assigned, calls, win, fakeCt, fakeBackend, services, session, backendCalls };
}

export async function start(o: Options = {}) {
    const built = await build(o);
    const { router, services, win } = built;
    const provide: Record<symbol, unknown> = { [SERVICES_KEY as symbol]: services, [CALLBACK_WINDOW_KEY as symbol]: win };
    const wrapper = mount(App, { attachTo: document.body, global: { plugins: [router, createAppI18n('de')], provide } });
    mounted.push(wrapper);
    await settle();
    return { ...built, wrapper };
}

/** Startup awaits real Web Crypto (PKCE) as well as promises, so a few macrotasks are needed. */
export async function settle() {
    for (let i = 0; i < 10; i++) {
        await flushPromises();
        await new Promise((resolve) => setTimeout(resolve, 0));
        await nextTick();
    }
}
