import type { BackendApi, LoginResult, SelfTestResult, SetupBody, SetupDone, SetupPrecheck } from '@/backend/api';
import { BackendProblem, BackendUnreachable, UnexpectedResponse } from '@/backend/problems';
import { checkPassword, DIGITS, LETTERS, SYMBOLS } from '@/password/rules';
import { tagDemo } from './marker';

/**
 * In-memory backend for tests and the demo. Applies the backend's rules (backend spec 4.1, 4.3 to 4.9, 5.1) in the
 * documented order of checks: token, id, authorization, existence, primary password, custom password, policy.
 * Never imported by production modules.
 */
export interface FakeBackendOptions {
    /** The person the fake acts as once logged in. Default 1. */
    personId?: number;
    admin?: boolean;
    /** Persons that exist in ChurchTools (not archived). Default: only `personId`. */
    existingPersonIds?: number[];
    /** The caller's ChurchTools password. Default `ct-password`. */
    primaryPassword?: string;
    requirePasswordForPasswordChange?: boolean;
    allowCustomPassword?: boolean;
    /** 12 to 64. */
    passwordLength?: number;
    version?: string;
    /** Passwords already stored, by person id. */
    entries?: Record<number, string>;
    /** Start without a token (every call gives `missing-token` until `login`). Default logged in. */
    loggedIn?: boolean;
    /** Login answers `no-service-access`. */
    noServiceAccess?: boolean;
    /** The ChurchTools origin `login` expects in `redirectUri`. Default `https://ct.example`. */
    ctOrigin?: string;
    /** Codes `login` accepts, each once. Default `['valid-code']`. */
    validCodes?: string[];
    /**
     * Setup mode (backend spec 4.10.1): only `getSetup` and `postSetup` work, everything else is `503 not-configured`;
     * a successful `postSetup` ends it. Default: configured (both setup calls give `409 already-configured`). The
     * instance a setup binds to is `ctOrigin` (the real backend takes the browser's `Origin`).
     *
     * Demo and tests only: the fake gives the HTTP answer (`503 not-configured`, and `500 misconfigured` through
     * `failNext`) that the contract cases check. In setup mode and when misconfigured the real backend sends CORS
     * headers only on `/v1/setup`, so on every other route a browser sees a transport error (`BackendUnreachable`), not a
     * readable problem.
     */
    unconfigured?: boolean;
    /** Local checks of the pre-check that fail, by name. */
    failingPrechecks?: string[];
    /** The service user's login `postSetup` accepts. Default `ctpassstore-api` / `Service-Pass-1`. */
    serviceUser?: { serviceLogin: string; servicePassword: string };
}

export interface FakeBackendSettings {
    requirePasswordForPasswordChange?: boolean;
    allowCustomPassword?: boolean;
    passwordLength?: number;
}

export interface FakeBackendControls {
    /** The next call fails with this problem (once). */
    failNext(slug: string, status: number, extra?: ProblemExtra): void;
    /**
     * The next call fails like the transport would: `unreachable` (network, CORS, timeout) or `unexpected` (an answer
     * off the contract, HTTP 502). `afterWrite`: the call still does its work first, like a timeout after the backend
     * stored the password. Once.
     */
    breakNext(kind: 'unreachable' | 'unexpected', options?: { afterWrite?: boolean }): void;
    /** The token has expired: calls give `token-expired` until the next `login`. */
    expireToken(): void;
    setSettings(settings: FakeBackendSettings): void;
    /** `GET /v1/entries/{id}` with the id as written in the path: strict decimal, else `invalid-id`. */
    getEntryRaw(id: string): Promise<'set' | 'none'>;
    /** The stored passwords by person id (plaintext, for assertions). */
    readonly entries: ReadonlyMap<number, string>;
}

type ProblemExtra = { retryAfter?: number; violations?: string[]; detail?: string; tests?: SelfTestResult['tests'] };

const ALLOWED = LETTERS + DIGITS + SYMBOLS;
/** The checks of `GET /v1/setup`, named as the backend names them. */
const PRECHECKS = ['PHP version and extensions', 'Config folder writable', 'Cache folder', 'Log folder', 'File locking'];
/** The checks `POST /v1/setup` adds with the new values (backend `FileInstaller`). */
const SETUP_CHECKS = ['Service user login', 'Extension module', 'Service user rights', 'Service user write rights', 'Password store readable', 'OAuth client'];
const SETUP_FIELDS = ['serviceLogin', 'servicePassword', 'oauthClientId', 'oauthClientSecret'] as const;
// The policy check itself is `checkPassword` (`password/rules.ts`), one source with the extension's own feedback.


const MAX_FIELD = 2048;

/** Backend spec 4.4 step 1: parsed, `https`, and the ChurchTools host and port. */
function redirectAllowed(redirectUri: string, ctOrigin: string): boolean {
    try {
        const url = new URL(redirectUri);
        const ct = new URL(ctOrigin);
        return url.protocol === 'https:' && url.username === '' && url.password === '' && url.host === ct.host;
    } catch {
        return false;
    }
}

function randomInt(max: number): number {
    const buffer = new Uint32Array(1);
    // Rejection sampling keeps the choice uniform.
    const limit = Math.floor(0x1_0000_0000 / max) * max;
    do crypto.getRandomValues(buffer);
    while (buffer[0]! >= limit);
    return buffer[0]! % max;
}

const pick = (set: string) => set[randomInt(set.length)]!;

function generate(length: number): string {
    const chars = [pick(LETTERS), pick(DIGITS), pick(SYMBOLS)];
    while (chars.length < length) chars.push(pick(ALLOWED));
    for (let i = chars.length - 1; i > 0; i--) {
        const j = randomInt(i + 1);
        [chars[i], chars[j]] = [chars[j]!, chars[i]!];
    }
    return chars.join('');
}

/** A token shaped like the backend's: the extension reads `sub` to bind it to the person. The signature is fake. */
function fakeJwt(personId: number): string {
    const part = (v: unknown) => btoa(JSON.stringify(v)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    return `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: String(personId), iss: 'fake' })}.ZmFrZQ`;
}

function problem(slug: string, status: number, extra: ProblemExtra = {}): BackendProblem {
    const p = new BackendProblem(slug, status);
    p.detail = extra.detail ?? `Fake backend: ${slug}`;
    if (extra.violations) p.violations = extra.violations;
    if (extra.retryAfter !== undefined) p.retryAfter = extra.retryAfter;
    if (extra.tests) p.tests = extra.tests;
    return p;
}

/** 32 random bytes, base64url, like the backend's `CLEANUP_TOKEN`. */
function cleanupToken(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function createFakeBackend(options: FakeBackendOptions = {}): BackendApi & FakeBackendControls {
    const me = options.personId ?? 1;
    const admin = options.admin ?? false;
    const existing = new Set(options.existingPersonIds ?? [me]);
    const primaryPassword = options.primaryPassword ?? 'ct-password';
    const settings = {
        requirePasswordForPasswordChange: options.requirePasswordForPasswordChange ?? true,
        allowCustomPassword: options.allowCustomPassword ?? true,
        passwordLength: options.passwordLength ?? 12,
    };
    const version = options.version ?? '1.0.0';
    const store = new Map<number, string>(Object.entries(options.entries ?? {}).map(([id, pwd]) => [Number(id), pwd]));
    const codes = new Set(options.validCodes ?? ['valid-code']);
    let loggedIn = options.loggedIn ?? true;
    let expired = false;
    let failure: BackendProblem | null = null;
    let broken: { kind: 'unreachable' | 'unexpected'; afterWrite: boolean } | null = null;
    let setupMode = options.unconfigured ?? false;
    const failingPrechecks = new Set(options.failingPrechecks ?? []);
    const serviceUser = options.serviceUser ?? { serviceLogin: 'ctpassstore-api', servicePassword: 'Service-Pass-1' };
    const check = (name: string, ok: boolean) => ({ name, status: ok ? ('ok' as const) : ('fail' as const), message: ok ? `${name}: ok.` : `${name}: failed.` });
    const prechecks = () => PRECHECKS.map((name) => check(name, !failingPrechecks.has(name)));

    const transportError = (kind: 'unreachable' | 'unexpected'): Error => (kind === 'unreachable' ? new BackendUnreachable() : new UnexpectedResponse(502));
    const step = (route: 'setup' | 'other' = 'other') => {
        if (broken && !broken.afterWrite) {
            const { kind } = broken;
            broken = null;
            throw transportError(kind);
        }
        if (failure) {
            const f = failure;
            failure = null;
            throw f;
        }
        if (route === 'other' && setupMode) throw problem('not-configured', 503);
    };
    /** The end of a call: a break meant for after the work happens here. */
    const finish = <T>(result: T): T => {
        if (broken?.afterWrite) {
            const { kind } = broken;
            broken = null;
            throw transportError(kind);
        }
        return result;
    };
    const authenticate = () => {
        step();
        if (!loggedIn) throw problem('missing-token', 401);
        if (expired) throw problem('token-expired', 401);
    };
    /** Steps 2 to 4 of backend spec 4.1 for `/v1/entries/{id}`. */
    const authorize = (id: number) => {
        authenticate();
        if (!Number.isSafeInteger(id) || id <= 0) throw problem('invalid-id', 400);
        if (id !== me && !admin) throw problem('forbidden', 403);
    };
    const requireExisting = (id: number) => {
        if (id !== me && !existing.has(id)) throw problem('person-not-found', 404);
    };
    const checkPrimary = (primaryPwd: string | undefined) => {
        if (!settings.requirePasswordForPasswordChange) return;
        if (primaryPwd === undefined || primaryPwd === '') throw problem('primary-password-required', 400);
        if (primaryPwd !== primaryPassword) throw problem('invalid-primary-password', 403);
    };

    return tagDemo({
        get entries() {
            return store;
        },
        failNext(slug, status, extra) {
            failure = problem(slug, status, extra);
        },
        breakNext(kind, opts) {
            broken = { kind, afterWrite: opts?.afterWrite === true };
        },
        expireToken() {
            expired = true;
        },
        setSettings(s) {
            Object.assign(settings, s);
        },

        async login(code, codeVerifier, redirectUri): Promise<LoginResult> {
            step();
            for (const field of [code, codeVerifier, redirectUri]) {
                if (field === '' || field.length > MAX_FIELD) throw problem('invalid-body', 400);
            }
            if (!redirectAllowed(redirectUri, options.ctOrigin ?? 'https://ct.example')) throw problem('invalid-body', 400);
            if (!codes.delete(code)) throw problem('oauth-code-invalid', 400);
            if (options.noServiceAccess) throw problem('no-service-access', 403);
            loggedIn = true;
            expired = false;
            return { accessToken: fakeJwt(me), expiresIn: 900, admin, version };
        },

        async getEntry(personId) {
            authorize(personId);
            requireExisting(personId);
            return finish(store.has(personId) ? 'set' : 'none');
        },

        async getEntryRaw(id) {
            authenticate();
            // Strict decimal: no sign, no leading zero, no whitespace, a safe integer.
            if (!/^[1-9][0-9]*$/.test(id) || !Number.isSafeInteger(Number(id))) throw problem('invalid-id', 400);
            const personId = Number(id);
            if (personId !== me && !admin) throw problem('forbidden', 403);
            requireExisting(personId);
            return store.has(personId) ? 'set' : 'none';
        },

        async putEntry(personId, body) {
            authorize(personId);
            checkPrimary(body.primaryPwd);
            requireExisting(personId);
            let password: string;
            let generated: string | undefined;
            if (body.secondaryPwd !== undefined) {
                if (!settings.allowCustomPassword) throw problem('custom-password-not-allowed', 400);
                const found = checkPassword(body.secondaryPwd, settings.passwordLength);
                if (found.length > 0) throw problem('password-invalid', 400, { violations: found });
                password = body.secondaryPwd;
            } else {
                password = generated = generate(settings.passwordLength);
            }
            store.set(personId, password);
            return finish(generated === undefined ? {} : { generated });
        },

        async deleteEntry(personId, primaryPwd) {
            authorize(personId);
            checkPrimary(primaryPwd);
            store.delete(personId);
            finish(undefined);
        },

        async selfTest(write = false): Promise<SelfTestResult> {
            authenticate();
            if (!admin) throw problem('forbidden', 403);
            const tests: SelfTestResult['tests'] = [
                { name: 'settings', status: 'ok', message: 'All settings can be read.' },
                { name: 'access', status: 'ok', message: 'The admin group is set.' },
                { name: 'encryption', status: 'ok', message: 'A test encryption succeeded.' },
            ];
            if (write) tests.push({ name: 'write', status: 'ok', message: 'The service user can write a test value.' });
            return { version, summary: `${tests.length} of ${tests.length} checks passed`, tests };
        },

        async getSetup(): Promise<SetupPrecheck> {
            step('setup');
            if (!setupMode) throw problem('already-configured', 409);
            return { state: 'unconfigured', version, tests: prechecks() };
        },

        async postSetup(body: SetupBody): Promise<SetupDone> {
            step('setup');
            if (!setupMode) throw problem('already-configured', 409);
            for (const field of SETUP_FIELDS) {
                if (typeof body[field] !== 'string' || body[field] === '') throw problem('invalid-body', 400, { detail: `${field} is required.` });
            }
            const loginOk = body.serviceLogin === serviceUser.serviceLogin && body.servicePassword === serviceUser.servicePassword;
            const tests = [check('Instance address', true), ...prechecks(), ...SETUP_CHECKS.map((name) => check(name, loginOk))];
            if (tests.some((t) => t.status === 'fail')) throw problem('setup-check-failed', 422, { tests });
            setupMode = false;
            return finish({ instanceUrl: options.ctOrigin ?? 'https://ct.example', oauthClientId: body.oauthClientId, version, tests, cleanupToken: cleanupToken() });
        },
    });
}
