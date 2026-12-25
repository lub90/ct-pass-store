/**
 * Startup (spec 3.2, 7.1): reads ChurchTools and the settings, binds the login to them and computes the app state.
 *
 * Order, each step only after the previous one allows it:
 * 1. On `/auth/callback`: keep the query in memory and replace the address with the bare callback path, so code and
 *    state are neither in the address bar, the history nor a `Referer` while ChurchTools is read. In a login popup:
 *    hand the code to the opener and stop (nothing else is read).
 * 2. `whoami` and the extension's rights (row 2), the layout and the settings (rows 3 to 5, with 4a: duplicates).
 * 3. `auth.configure()` with the settings and `auth.bindPerson()` with whoami's id, before any login decision.
 * 4. On `/auth/callback` as a page: complete the login (a token of another person is refused); `oauth-code-invalid`
 *    retries the login once (spec 8.2). Otherwise without a usable token: a page login, unless one just completed
 *    (`recentPageLogin`, loop guard) — then `backend-error` without a redirect.
 * 5. Rows 6 to 10 from the login result and the session (role and version follow the token, display only).
 */
import { computed, inject, ref, type ComputedRef, type InjectionKey, type Ref } from 'vue';
import type { Router } from 'vue-router';
import { forwardPopupCallback, isCallbackPath, LoginStateError, type CallbackWindow } from '../backend/auth';
import { BackendProblem } from '../backend/problems';
import { CALLBACK_PATH, EXTENSION_KEY } from '../config';
import { NotAuthenticatedError } from 'ct-utils';
import type { SettingsV2 } from '../model/schemas';
import { loadOperatorStatus, type OperatorStatus } from '../setup/provision/operator';
import type { Read } from '../store/repository';
import {
    canViewAccess,
    computeAppState,
    loginOutcome,
    settingsEditorFrom,
    settingsReaderIn,
    settingsReady,
    type AppState,
    type Failure,
    type SettingsEditor,
} from './app-state';
import type { Services } from './services';
import { LoginLoop, type Session } from './useSession';

export interface AppStateHandle {
    state: ComputedRef<AppState>;
    /** Why the state is `backend-error`, if it is. */
    failure: ComputedRef<Failure | null>;
    settingsEditor: Ref<SettingsEditor>;
    /** The person sees the settings pages, also without the right to change them (`settingsReaderIn`: the admins). */
    settingsReader: ComputedRef<boolean>;
    /** The operator (W3): super admin with `view` and `create custom category`; only they may set up, reconnect, back up and restore. */
    operator: Ref<boolean>;
    /** Why not, for the pages that tell it; `null` until known (or when it couldn't be read). */
    operatorStatus: Ref<OperatorStatus | null>;
    /**
     * Operators only: layout-2 `settings` are stored, but `access` is missing or names no admins
     * group, so they were probably written outside the setup. Pages show a warning in the states `user` and `admin`.
     */
    accessUnconfigured: Ref<boolean>;
    /** The settings read at startup (`ok` only), for the pages; `reloadSettings()` refreshes them. */
    settings: Ref<SettingsV2 | null>;
    /** The ChurchTools person logged in (whoami), once known. „Mein Passwort“ acts for this person only. */
    personId: Ref<number | null>;
    /**
     * Reads `settings` again (e.g. after `custom-password-not-allowed`); keeps the old ones if the read fails.
     * `backendUrl` and `oauthClientId` stay as at startup (or as the setup wizard's step 10 wrote them, `releaseLogin`):
     * the login is configured with them, and a new address saved elsewhere takes effect only with the next page load.
     */
    reloadSettings(): Promise<void>;
    /** `update-needed`: the stored `schema`. */
    storedSchema: Ref<number | null>;
    appVersion: string;
    /** Display only (from the token), like `session.admin`; held while the setup wizard's login is configured. */
    backendVersion: Readonly<Ref<string | null>>;
    admin: Readonly<Ref<boolean>>;
    /**
     * The setup wizard configures `Auth` for its own backend address and client (step 9) before `settings` name them
     * (wizard spec 6 item 2): from then on the state keeps the role and version of the configured backend's login
     * instead of following the wizard's token, so the wizard's login never counts as the app's login and no state page
     * replaces the wizard. `releaseLogin()` once step 10 has written `settings`; otherwise it holds until the next
     * page load (the wizard gives `Auth` the startup configuration back, same rule).
     */
    holdLogin(): void;
    /**
     * Step 10 wrote `backendUrl` and `oauthClientId`, the ones step 9 configured `Auth` with: they are the app's now.
     * `settings` take them at once (no page of this tab builds a backend client for the old address any
     * more, so no request body goes there), then the rest of `settings` is read again.
     */
    releaseLogin(written: { backendUrl: string; oauthClientId: string }): Promise<void>;
    /** True on `/auth/callback` until the login there is done. */
    onCallback: Ref<boolean>;
    /**
     * The overview's last successful self-test (`failed`: number of failed checks), so coming back to it doesn't run
     * `GET /v1/test` again every time. Display only; the settings overview decides how long it is used.
     */
    selfTestCache: Ref<{ baseUrl: string; at: number; failed: number } | null>;
    start(): Promise<void>;
    /** „Erneut anmelden“: a page login on the person's request, past the loop guard. */
    loginAgain(): void;
}

export interface AppStateDeps {
    services: Services;
    router: Router;
    session: Session;
    callbackWindow: CallbackWindow;
    appVersion: string;
}

export function createAppState(deps: AppStateDeps): AppStateHandle {
    const { services, router, session } = deps;
    const { ct, store, auth } = services;

    const loading = ref(true);
    const anonymous = ref(false);
    const view = ref<boolean | null>(null);
    const ctError = ref<{ error: unknown } | null>(null);
    const outdatedLayout = ref(false);
    const storedSchema = ref<number | null>(null);
    /** Row 4a: categories with several values (E1). */
    const duplicates = ref<('settings' | 'access')[]>([]);
    const ready = ref(false);
    const loginError = ref<{ error: unknown } | null>(null);
    const settingsEditor = ref<SettingsEditor>({ settings: false, access: false });
    /** `view custom data` on `access` (A2). */
    const viewAccess = ref(false);
    const operator = ref(false);
    const operatorStatus = ref<OperatorStatus | null>(null);
    const accessUnconfigured = ref(false);
    const settings = ref<SettingsV2 | null>(null);
    const personId = ref<number | null>(null);
    const onCallback = ref(false);
    const selfTestCache = ref<{ baseUrl: string; at: number; failed: number } | null>(null);

    /** Set by `holdLogin()`: the role and version of the configured backend's login when the wizard took over `Auth`. */
    const held = ref<{ admin: boolean; backendVersion: string | null } | null>(null);
    const admin = computed(() => (held.value ? held.value.admin : session.admin.value));
    const backendVersion = computed(() => (held.value ? held.value.backendVersion : session.backendVersion.value));

    /** The session reports a login loop later on (a token problem right after a page login). */
    const effectiveLoginError = computed(() => loginError.value ?? (session.loginLoop.value ? { error: new LoginLoop() } : null));

    const state = computed(() =>
        computeAppState({
            loading: loading.value,
            anonymous: anonymous.value,
            view: view.value,
            ctFailed: ctError.value !== null,
            outdatedLayout: outdatedLayout.value,
            newerSchema: storedSchema.value !== null,
            duplicates: duplicates.value,
            settingsReady: ready.value,
            login: loginOutcome(effectiveLoginError.value?.error ?? null),
            backendVersion: backendVersion.value,
            appVersion: deps.appVersion,
            admin: admin.value,
        }),
    );

    const settingsReader = computed(() => settingsReaderIn(state.value, viewAccess.value));

    const failure = computed<Failure | null>(() => {
        if (state.value !== 'backend-error') return null;
        if (ctError.value) return { kind: 'churchtools', error: ctError.value.error };
        if (duplicates.value.length > 0) return { kind: 'duplicates', categories: duplicates.value };
        return { kind: 'login', error: effectiveLoginError.value?.error ?? null };
    });

    /** Leaves the callback URL (the code must not stay in the address bar or the history). */
    async function leaveCallback(path = '/'): Promise<void> {
        if (!onCallback.value) return;
        await router.replace(path);
        onCallback.value = false;
    }

    /** ChurchTools failed: `NotAuthenticatedError` is row 2, everything else an outage. */
    function ctFailed(error: unknown): void {
        if (error instanceof NotAuthenticatedError) anonymous.value = true;
        else ctError.value = { error };
    }

    /** What the person may change and see of the settings. Only for display: ChurchTools checks each read and write. */
    async function readSettingsRights(permissions: Awaited<ReturnType<typeof ct.globalPermissions>>): Promise<{ editor: SettingsEditor; viewAccess: boolean }> {
        const none = { editor: { settings: false, access: false }, viewAccess: false };
        try {
            const moduleId = await ct.moduleId(EXTENSION_KEY);
            if (moduleId === null) return none;
            const categories = await ct.categories(moduleId);
            return { editor: settingsEditorFrom(permissions, categories), viewAccess: canViewAccess(permissions, categories) };
        } catch {
            // Without the categories nobody counts as settings editor, nor as admin by their ChurchTools rights.
            return none;
        }
    }

    /** Rows 2 to 5. Returns what the login needs when it may follow. */
    async function readChurchTools(): Promise<{ personId: number; backendUrl: string; clientId: string } | null> {
        let person: number;
        try {
            person = (await ct.whoami()).id;
            const permissions = await ct.globalPermissions();
            view.value = permissions.view;
            if (!permissions.view) return null;
            try {
                operatorStatus.value = await loadOperatorStatus(ct, person, permissions);
            } catch {
                // Display only: whoever it can't be read for is no operator here; ChurchTools checks every request anyway.
                operatorStatus.value = null;
            }
            operator.value = operatorStatus.value?.operator === true;
            const [{ outdatedLayout: old, settings: read }, access, rights] = await Promise.all([
                store.readStartup(),
                // `access` matters here only for a newer schema and duplicates (row 4a); people who can't read it
                // aren't stopped by it here (the backend refuses duplicates anyway).
                store.readAccess().catch(() => null),
                readSettingsRights(permissions),
            ]);
            settingsEditor.value = rights.editor;
            viewAccess.value = rights.viewAccess;
            outdatedLayout.value = old;
            // A newer value among several is row 4a, not 4 (S4): editors choose one (the newer one can't be kept).
            const newer = [read, access].find((r): r is Extract<Read<unknown>, { state: 'newer' }> => r?.state === 'newer');
            if (newer) storedSchema.value = newer.schema;
            duplicates.value = [read.state === 'duplicates' ? ('settings' as const) : null, access?.state === 'duplicates' ? ('access' as const) : null].filter((c) => c !== null);
            ready.value = settingsReady(read);
            if (read.state === 'ok') settings.value = read.value;
            personId.value = person;
            // One more read for operators only; one that fails tells nothing (unknown is not missing).
            if (operator.value && read.state === 'ok' && !old && access !== null) accessUnconfigured.value = !(await store.accessNamesAdminsGroup().catch(() => true));
        } catch (error) {
            ctFailed(error);
            return null;
        }
        if (outdatedLayout.value || storedSchema.value !== null || duplicates.value.length > 0 || !ready.value) return null;
        const { backendUrl, oauthClientId } = settings.value ?? {};
        if (!backendUrl || !oauthClientId) return null;
        return { personId: person, backendUrl, clientId: oauthClientId };
    }

    /** Step 4. Resolves when the login is decided; stays pending while the page leaves for a page login. */
    async function login(callbackQuery: Record<string, unknown> | null, callbackFailed: boolean): Promise<void> {
        if (callbackFailed) {
            loginError.value = { error: new LoginStateError() };
            await leaveCallback();
            return;
        }
        if (callbackQuery) {
            try {
                const path = await auth.completePageLogin(callbackQuery);
                await leaveCallback(path);
            } catch (error) {
                if (error instanceof BackendProblem && error.slug === 'oauth-code-invalid' && auth.claimLoginRetry()) {
                    await leaveCallback();
                    await pageLogin('/');
                    return;
                }
                loginError.value = { error };
                await leaveCallback();
            }
            return;
        }
        if (auth.info()) return;
        if (auth.recentPageLogin()) {
            loginError.value = { error: new LoginLoop() };
            return;
        }
        await pageLogin(router.currentRoute.value.fullPath);
    }

    async function pageLogin(returnPath: string): Promise<void> {
        try {
            await auth.startPageLogin(returnPath);
        } catch (error) {
            loginError.value = { error };
        }
    }

    let started: Promise<void> | null = null;

    function start(): Promise<void> {
        started ??= run();
        return started;
    }

    async function run(): Promise<void> {
        await router.isReady();
        const route = router.currentRoute.value;
        let callbackQuery: Record<string, unknown> | null = null;
        let callbackFailed = false;
        if (isCallbackPath(route.path)) {
            onCallback.value = true;
            const query = { ...route.query };
            // Still the callback route (the loading line says the login is finishing), only without the query.
            await router.replace(`/${CALLBACK_PATH}`);
            const handled = forwardPopupCallback(query, deps.callbackWindow);
            // A login popup: the opener exchanges the code; this window closes and shows nothing else.
            if (handled === 'forwarded' || handled === 'closed') return;
            if (handled === 'page') callbackQuery = query;
            else callbackFailed = true;
        }

        const found = await readChurchTools();
        if (found === null) {
            await leaveCallback();
            loading.value = false;
            return;
        }
        auth.configure({ backendUrl: found.backendUrl, clientId: found.clientId });
        auth.bindPerson(found.personId);
        // The login error, if any, is set before `loading` ends, so no role is ever shown in between.
        await login(callbackQuery, callbackFailed);
        loading.value = false;
    }

    async function reloadSettings(): Promise<void> {
        try {
            const read = await store.readSettings();
            if (read.state !== 'ok') return;
            // Never adopted from a later read: without settings at startup there is no configured backend.
            const { backendUrl, oauthClientId } = settings.value ?? {};
            const next: SettingsV2 = { ...read.value };
            delete next.backendUrl;
            delete next.oauthClientId;
            if (backendUrl !== undefined) next.backendUrl = backendUrl;
            if (oauthClientId !== undefined) next.oauthClientId = oauthClientId;
            settings.value = next;
        } catch {
            // The settings of startup stay; the backend decides each request anyway.
        }
    }

    function holdLogin(): void {
        held.value ??= { admin: session.admin.value, backendVersion: session.backendVersion.value };
    }

    function releaseLogin(written: { backendUrl: string; oauthClientId: string }): Promise<void> {
        held.value = null;
        // Without settings at startup (a first setup) the app state stays `setup-needed` until the next page load.
        if (settings.value) settings.value = { ...settings.value, backendUrl: written.backendUrl, oauthClientId: written.oauthClientId };
        return reloadSettings();
    }

    function loginAgain(): void {
        void auth.startPageLogin(router.currentRoute.value.fullPath).catch(() => undefined);
    }

    return {
        state,
        failure,
        settingsEditor,
        settingsReader,
        operator,
        operatorStatus,
        accessUnconfigured,
        settings,
        personId,
        reloadSettings,
        storedSchema,
        appVersion: deps.appVersion,
        backendVersion,
        admin,
        holdLogin,
        releaseLogin,
        onCallback,
        selfTestCache,
        start,
        loginAgain,
    };
}

export const APP_STATE_KEY: InjectionKey<AppStateHandle> = Symbol('app-state');

export function useAppState(): AppStateHandle {
    const handle = inject(APP_STATE_KEY, null);
    if (!handle) throw new Error('No app state provided');
    return handle;
}
