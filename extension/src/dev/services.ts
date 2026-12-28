/**
 * Demo mode, the default of `npm run dev` (spec 13.6): the app runs against `FakeChurchTools` and `FakeBackend` with
 * the invented data of `demo-data.ts`, so development never writes into a real instance. The state (scenario,
 * stored values, passwords) is kept in `localStorage` — only here, only in development. A small floating switch
 * changes the scenario.
 *
 * `main.ts` selects this module only when `import.meta.env.DEV && import.meta.env.MODE !== 'real'`; a production
 * build drops it (`check-dist` fails on the demo marker or any demo data string).
 */
import * as v from 'valibot';
import type { BackendApi } from '../backend/api';
import { Auth, POPUP_MESSAGE, TOKEN_KEY, type AuthEnv, type MessageLike, type PopupLike, type StorageLike } from '../backend/auth';
import { backendBase } from '../backend/http';
import { APP_VERSION, BASE_PATH, CALLBACK_PATH, EXTENSION_KEY } from '../config';
import { ChurchToolsKv, CtHttpError, type CtApi, type CtCategory, type CtValue, type Permissions } from 'ct-utils';
import type { Language } from '../i18n';
import { ExtensionStore } from '../store/repository';
import type { Services } from '../app/services';
import {
    DEMO_ACCESS_CATEGORY,
    DEMO_ADMIN_ID,
    DEMO_ADMIN_VIEW_GROUPS,
    DEMO_BACKEND_URL,
    DEMO_CT_ORIGIN,
    DEMO_CT_PASSWORD,
    DEMO_ENCRYPTION_CATEGORY,
    DEMO_FOREIGN_BACKEND_URL,
    DEMO_FOREIGN_CT_ORIGIN,
    DEMO_MODULE_ID,
    DEMO_OAUTH_CLIENT,
    DEMO_OPERATOR_PERMISSIONS,
    DEMO_PERMISSIONS,
    DEMO_PUBLIC_KEY,
    DEMO_SEED,
    DEMO_SETTINGS_CATEGORY,
    DEMO_STORAGE_KEY,
    DEMO_USER_ID,
} from './demo-data';
import { createFakeBackend } from './fake-backend';
import { createFakeChurchTools } from 'ct-utils/fake';
import { withOwnDataLevel } from './fake-own-data';
import { tagDemo } from './marker';
import { V000_DEMO } from '../migrations/v0.0.0/dev/demo'; // migration v0.0.0 hook

type FakeSeed = Parameters<typeof createFakeChurchTools>[0];
type FakePerson = FakeSeed['persons'][number];
type FakeGrant = NonNullable<FakeSeed['grants']>[number];

/**
 * A demo scenario a migration folder adds (`migrations/<version>/dev/demo.ts`): an installation the migration starts
 * from. It is a setup scenario like `setup-needed`: Ada is the operator, ChurchTools has an `https` address, the
 * backend waits for its setup, and it starts fresh on every load.
 */
export interface ExtraDemoScenario<Id extends string = string> {
    id: Id;
    /** The name in the demo switch. */
    label: string;
    /** The stored values it starts with. */
    values(): CtValue[];
    /** The persons it has besides the demo seed's (`DEMO_SEED.persons`). */
    persons: FakePerson[];
    /** All categories of the extension. */
    categories: CtCategory[];
    /** What Ada may do. */
    permissions: Permissions;
    /** Rights granted from the start. */
    grants: FakeGrant[];
    /** Ada may view every group. */
    viewAllGroups: boolean;
}

const CORE_SCENARIOS = ['user', 'admin', 'setup-needed', 'reconnect', 'backup', 'no-access', 'churchtools-error', 'version-mismatch'] as const;
type CoreScenario = (typeof CORE_SCENARIOS)[number];
const EXTRA_SCENARIOS = [
    V000_DEMO, // migration v0.0.0 hook
] as const;
export type DemoScenario = CoreScenario | (typeof EXTRA_SCENARIOS)[number]['id'];
const EXTRAS: readonly ExtraDemoScenario[] = EXTRA_SCENARIOS;
/**
 * The demo switch's list: the core scenarios, then those of the migration folders. A function, like `stateSchema`: a
 * computation at the top level (a spread, a call) would stay in a production build and keep every scenario with it.
 */
export function demoScenarios(): DemoScenario[] {
    return [...CORE_SCENARIOS, ...EXTRAS.map((s) => s.id as DemoScenario)];
}

const SCENARIO_LABELS: Record<CoreScenario, string> = {
    user: 'Nutzer (Bruno)',
    admin: 'Admin (Ada)',
    'setup-needed': 'Einrichtung fehlt',
    reconnect: 'Backend neu verbinden',
    backup: 'Sicherung (Betreiber)',
    'no-access': 'Kein Zugriff',
    'churchtools-error': 'ChurchTools-Fehler',
    'version-mismatch': 'Versionen passen nicht',
};

const extraScenario = (scenario: DemoScenario): ExtraDemoScenario | undefined => EXTRAS.find((s) => s.id === scenario);
const labelOf = (scenario: DemoScenario): string => extraScenario(scenario)?.label ?? SCENARIO_LABELS[scenario as CoreScenario];

export interface DemoControls {
    readonly scenario: DemoScenario;
    /** Keeps the scenario and reloads the page. */
    setScenario(scenario: DemoScenario): void;
    /** Forgets everything the demo kept and reloads the page. */
    reset(): void;
}

/** The browser as the demo needs it; `startDemo` passes the real one, tests pass fakes. */
export interface DemoEnv {
    /** `localStorage`; may be missing or throw (then nothing is kept). */
    storage: StorageLike | null;
    origin: string;
    reload(): void;
    now(): number;
    /** The extension's version; the demo backend answers with the same `x.y.z`. */
    appVersion: string;
}

const stateSchema = () =>
    v.object({
        scenario: v.optional(v.picklist(demoScenarios())),
        values: v.optional(v.array(v.object({ id: v.pipe(v.number(), v.safeInteger()), dataCategoryId: v.pipe(v.number(), v.safeInteger()), value: v.string() }))),
        entries: v.optional(v.record(v.pipe(v.string(), v.regex(/^[1-9][0-9]*$/)), v.string())),
    });
type DemoState = v.InferOutput<ReturnType<typeof stateSchema>>;

/** The kept state; anything unreadable counts as nothing kept (the invented data). */
function loadState(storage: StorageLike | null): DemoState {
    let raw: string | null;
    try {
        raw = storage?.getItem(DEMO_STORAGE_KEY) ?? null;
    } catch {
        return {};
    }
    if (raw === null) return {};
    try {
        const parsed = v.safeParse(stateSchema(), JSON.parse(raw));
        return parsed.success ? parsed.output : {};
    } catch {
        return {};
    }
}

function saveState(storage: StorageLike | null, state: DemoState): void {
    try {
        storage?.setItem(DEMO_STORAGE_KEY, JSON.stringify(state));
    } catch {
        // Blocked storage: the demo still works, it just forgets on reload.
    }
}

class MemoryStorage implements StorageLike {
    private readonly map = new Map<string, string>();
    getItem(key: string): string | null {
        return this.map.get(key) ?? null;
    }
    setItem(key: string, value: string): void {
        this.map.set(key, value);
    }
    removeItem(key: string): void {
        this.map.delete(key);
    }
}

const seedValues = (): CtValue[] => [
    { id: 1, dataCategoryId: DEMO_SETTINGS_CATEGORY, value: JSON.stringify(DEMO_SEED.settings) },
    { id: 2, dataCategoryId: DEMO_ACCESS_CATEGORY, value: JSON.stringify(DEMO_SEED.access) },
];

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** The stored settings value as the fake backend reads it (like the real one reads the KV store); `{}` if unreadable. */
function storedSettings(values: CtValue[]): Record<string, unknown> {
    const raw = values.find((x) => x.dataCategoryId === DEMO_SETTINGS_CATEGORY)?.value;
    try {
        const parsed: unknown = raw === undefined ? null : JSON.parse(raw);
        return isObject(parsed) ? parsed : {};
    } catch {
        return {};
    }
}

/**
 * The login popup of the setup scenarios: the demo has no OAuth, so the "popup" answers at once like the callback
 * after a ChurchTools login, with a code the demo backend accepts. `listen` is the `Auth` env's message hook.
 */
function demoPopup(origin: string, codes: string[], listeners: Set<(event: MessageLike) => void>): () => PopupLike {
    return () => {
        const popup: PopupLike & { closed: boolean } = {
            closed: false,
            close: () => void (popup.closed = true),
            location: {
                replace: (url: string) => {
                    const state = new URL(url).searchParams.get('state');
                    const code = codes.shift() ?? 'demo-no-code-left';
                    setTimeout(() => {
                        for (const listener of listeners) listener({ origin, source: popup, data: { type: POPUP_MESSAGE, state, code } });
                        popup.closed = true;
                    }, 0);
                },
            },
        };
        return popup;
    };
}

/** A token shaped like the backend's (the app reads `sub`); the signature is fake. */
function demoJwt(personId: number): string {
    const part = (x: unknown) => btoa(JSON.stringify(x)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    return `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: String(personId), iss: 'demo' })}.ZGVtbw`;
}

/** `x.y.z` of the app's version; for the mismatch scenario, the next MAJOR. */
function backendVersion(appVersion: string, mismatch: boolean): string {
    const match = /^(\d+)\.(\d+)\.(\d+)/.exec(appVersion);
    const [major, minor, patch] = match ? [Number(match[1]), Number(match[2]), Number(match[3])] : [0, 1, 0];
    return mismatch ? `${major + 1}.0.0` : `${major}.${minor}.${patch}`;
}

export function createDemoServices(language: Language, env: DemoEnv): Services & { demo: DemoControls } {
    const state = loadState(env.storage);
    const scenario: DemoScenario = state.scenario ?? 'user';
    const asAdmin = scenario !== 'user' && scenario !== 'no-access';
    const me = asAdmin ? DEMO_ADMIN_ID : DEMO_USER_ID;
    /**
     * The wizard's scenarios (wizard spec 5, 6): Ada is the operator (a super admin), ChurchTools has an `https`
     * address, and the backend waits for its setup. `setup-needed` is a fresh instance (no values at all);
     * `reconnect` a running installation whose backend lost its credentials. Both start fresh on every load and keep
     * nothing they write (the other scenarios stay intact). A migration folder's scenario (`ExtraDemoScenario`) is one
     * too.
     */
    const extra = extraScenario(scenario);
    const setupScenario = scenario === 'setup-needed' || scenario === 'reconnect' || extra !== undefined;
    const keepCt = !setupScenario;
    const values: CtValue[] =
        scenario === 'setup-needed'
            ? []
            : scenario === 'reconnect'
              ? [...seedValues(), { id: 3, dataCategoryId: DEMO_ENCRYPTION_CATEGORY, value: JSON.stringify({ publicKey: DEMO_PUBLIC_KEY }) }]
              : extra
                ? extra.values()
                : (state.values ?? seedValues());
    const ctOrigin = setupScenario ? DEMO_CT_ORIGIN : env.origin;
    const entries: Record<number, string> = state.entries
        ? Object.fromEntries(Object.entries(state.entries).map(([id, pwd]) => [Number(id), pwd]))
        : { ...DEMO_SEED.entries };

    /** `reconnect` and `backup`: a running installation with all four categories, Ada holds the operator rights. */
    const installed = scenario === 'reconnect' || scenario === 'backup';
    const permissions = extra ? extra.permissions : installed ? DEMO_OPERATOR_PERMISSIONS : asAdmin ? DEMO_PERMISSIONS.admin : DEMO_PERMISSIONS.user;
    const fakeCt = withOwnDataLevel(
        createFakeChurchTools({
            moduleKey: EXTENSION_KEY,
            moduleId: DEMO_MODULE_ID,
            currentPersonId: me,
            persons: extra ? [...DEMO_SEED.persons, ...extra.persons] : DEMO_SEED.persons,
            groups: DEMO_SEED.groups,
            categories: extra ? extra.categories : installed ? [...DEMO_SEED.categories, ...DEMO_SEED.installedCategories] : DEMO_SEED.categories,
            values,
            permissions: scenario === 'no-access' ? { ...permissions, view: false } : permissions,
            viewGroupIds: asAdmin ? DEMO_ADMIN_VIEW_GROUPS : [],
            ...(setupScenario || scenario === 'backup' ? { superAdminIds: [DEMO_ADMIN_ID], groupRoles: DEMO_SEED.groupRoles } : {}),
            ...(extra ? { grants: extra.grants, viewAllGroups: extra.viewAllGroups } : {}),
            ...(scenario === 'reconnect' ? { oauthClients: [{ id: 1, identifier: DEMO_OAUTH_CLIENT }] } : {}),
        }),
        1, // every status shows its persons their own login name
    );
    /**
     * The service user's login the demo backends accept: whatever the wizard last set as the person's password (in
     * memory only, like the wizard's own copy). The fake backends keep this object and read it on every `postSetup`.
     */
    const serviceLogin = { serviceLogin: '', servicePassword: '' };

    const keep = (): void => {
        saveState(env.storage, {
            ...loadState(env.storage),
            scenario,
            ...(keepCt ? { values: fakeCt.dumpValues() } : {}),
            entries: Object.fromEntries([...fakeBackend.entries].map(([id, pwd]) => [String(id), pwd])),
        });
    };
    /** Runs a write and keeps the state afterwards, also when it failed (a timeout may come after the write). */
    const kept = <T>(write: () => Promise<T>): Promise<T> => write().finally(keep);

    const ct: CtApi = {
        ...fakeCt,
        globalPermissions: () =>
            scenario === 'churchtools-error' ? Promise.reject(new CtHttpError(503, 'Demo: ChurchTools is unavailable')) : fakeCt.globalPermissions(),
        createValue: (...args) => kept(() => fakeCt.createValue(...args)),
        updateValue: (...args) => kept(() => fakeCt.updateValue(...args)),
        deleteValue: (...args) => kept(() => fakeCt.deleteValue(...args)),
        setPersonPassword: async (personId, password) => {
            await fakeCt.setPersonPassword(personId, password);
            serviceLogin.serviceLogin = await fakeCt.personCmsUserId(personId);
            serviceLogin.servicePassword = password;
        },
    };

    const version = backendVersion(env.appVersion, scenario === 'version-mismatch');
    const codes = Array.from({ length: 20 }, (_, i) => `demo-code-${i + 1}`);
    const fakeBackend = createFakeBackend({
        personId: me,
        admin: asAdmin,
        existingPersonIds: DEMO_SEED.persons.filter((p) => !('archived' in p && p.archived)).map((p) => p.id),
        primaryPassword: DEMO_CT_PASSWORD,
        version,
        entries,
        ctOrigin,
        validCodes: [...codes],
        ...(setupScenario ? { unconfigured: true, serviceUser: serviceLogin } : {}),
    });
    /** `DEMO_FOREIGN_BACKEND_URL`: a backend whose setup binds it to another ChurchTools (the binding check fails). */
    const foreignBackend: BackendApi = createFakeBackend({ personId: me, admin: asAdmin, version, ctOrigin: DEMO_FOREIGN_CT_ORIGIN, unconfigured: true, serviceUser: serviceLogin });
    /** Like the real backend, the fake follows the stored settings on every request. */
    const syncSettings = (): void => {
        const s = storedSettings(fakeCt.dumpValues());
        fakeBackend.setSettings({
            ...(typeof s.requirePasswordForPasswordChange === 'boolean' ? { requirePasswordForPasswordChange: s.requirePasswordForPasswordChange } : {}),
            ...(typeof s.allowCustomPassword === 'boolean' ? { allowCustomPassword: s.allowCustomPassword } : {}),
            ...(typeof s.passwordLength === 'number' ? { passwordLength: s.passwordLength } : {}),
        });
    };
    const backendApi: BackendApi = {
        login: (...args) => fakeBackend.login(...args),
        getEntry: (id) => (syncSettings(), fakeBackend.getEntry(id)),
        putEntry: (id, body) => (syncSettings(), kept(() => fakeBackend.putEntry(id, body))),
        deleteEntry: (id, pwd) => (syncSettings(), kept(() => fakeBackend.deleteEntry(id, pwd))),
        selfTest: (write) => (syncSettings(), fakeBackend.selfTest(write)),
        getSetup: () => fakeBackend.getSetup(),
        postSetup: (body) => fakeBackend.postSetup(body),
    };

    // The login is already done: the token belongs to the backend the stored settings name, so a changed address in
    // the demo still starts logged in after the reload.
    const sessionStorage = new MemoryStorage();
    const listeners = new Set<(event: MessageLike) => void>();
    const stored = storedSettings(values).backendUrl;
    const tokenBackend = typeof stored === 'string' && stored !== '' ? stored : DEMO_BACKEND_URL;
    sessionStorage.setItem(
        TOKEN_KEY,
        JSON.stringify({
            accessToken: demoJwt(me),
            expiresAt: env.now() + 24 * 60 * 60 * 1000,
            admin: asAdmin,
            version,
            backend: backendBase(tokenBackend),
            person: me,
        }),
    );
    const authEnv: AuthEnv = {
        origin: ctOrigin,
        instanceBaseUrl: ctOrigin,
        redirectPath: `${BASE_PATH}${CALLBACK_PATH}`,
        storage: () => sessionStorage,
        // No real OAuth in the demo: a login that would leave the page does nothing, a popup is "blocked" — except in
        // the setup scenarios, whose binding check (step 9) needs one login.
        assign: () => undefined,
        open: setupScenario ? demoPopup(ctOrigin, codes, listeners) : () => null,
        listen: (handler) => {
            listeners.add(handler);
            return () => void listeners.delete(handler);
        },
        every: () => () => undefined,
        now: env.now,
    };
    const auth = new Auth(() => backendApi, authEnv);

    const demo: DemoControls = {
        scenario,
        setScenario(next) {
            saveState(env.storage, { ...loadState(env.storage), scenario: next });
            env.reload();
        },
        reset() {
            try {
                env.storage?.removeItem(DEMO_STORAGE_KEY);
            } catch {
                // Nothing kept anyway.
            }
            env.reload();
        },
    };

    return tagDemo({
        ct,
        store: new ExtensionStore(new ChurchToolsKv(ct, EXTENSION_KEY)),
        auth,
        backend: (url) => (setupScenario && backendBase(url) === backendBase(DEMO_FOREIGN_BACKEND_URL) ? foreignBackend : backendApi),
        language,
        appVersion: env.appVersion,
        ctBaseUrl: ctOrigin,
        reloadPage: env.reload,
        demo,
    });
}

/** The floating switch: scenario, the demo ChurchTools password, and a reset. Plain DOM with text only. */
export function mountDemoSwitch(doc: Document, controls: DemoControls): HTMLElement {
    const box = doc.createElement('aside');
    box.setAttribute('aria-label', 'Demo-Modus');
    Object.assign(box.style, {
        position: 'fixed',
        right: '8px',
        bottom: '8px',
        zIndex: '2000',
        padding: '6px 8px',
        font: '12px/1.4 system-ui, sans-serif',
        background: '#fff8c5',
        color: '#3b2f00',
        border: '1px solid #c9a800',
        borderRadius: '6px',
        display: 'flex',
        gap: '6px',
        alignItems: 'center',
        flexWrap: 'wrap',
        maxWidth: 'calc(100vw - 16px)',
    });

    const label = doc.createElement('label');
    label.textContent = 'Demo: ';
    const select = doc.createElement('select');
    for (const scenario of demoScenarios()) {
        const option = doc.createElement('option');
        option.value = scenario;
        option.textContent = labelOf(scenario);
        select.append(option);
    }
    select.value = controls.scenario;
    select.addEventListener('change', () => controls.setScenario(select.value as DemoScenario));
    label.append(select);

    const hint = doc.createElement('span');
    hint.textContent = `ChurchTools-Passwort: ${DEMO_CT_PASSWORD}`;

    const reset = doc.createElement('button');
    reset.type = 'button';
    reset.textContent = 'Zurücksetzen';
    reset.addEventListener('click', () => controls.reset());

    box.append(label, hint, reset);
    doc.body.append(box);
    return box;
}

/** `main.ts` in demo mode: the demo services for this browser, with the switch on the page. */
export function startDemo(language: Language): Services {
    let storage: StorageLike | null;
    try {
        storage = window.localStorage;
    } catch {
        storage = null;
    }
    const services = createDemoServices(language, {
        storage,
        origin: window.location.origin,
        reload: () => window.location.reload(),
        now: () => Date.now(),
        appVersion: APP_VERSION,
    });
    mountDemoSwitch(document, services.demo);
    return services;
}
