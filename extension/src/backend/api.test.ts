import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBackendApi } from './api';
import { BackendProblem, BackendUnreachable, UnexpectedResponse } from './problems';

/** `getSetup` and `postSetup` (backend spec 4.10). The other calls are covered in `http.test.ts`. */
const TYPE = 'https://github.com/lub90/ct-pass-store/blob/main/backend/docs/problems.md';
const json = (status: number, body: unknown, contentType = 'application/json') =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': contentType } });
const problem = (status: number, slug: string, extra: object = {}) =>
    json(status, { type: `${TYPE}#${slug}`, title: 't', status, detail: 'd', ...extra }, 'application/problem+json');

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

const api = (token: string | null = 'tok-123') => createBackendApi('https://pw.example/backend/', () => token);
const lastCall = () => {
    const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
    return { url, init, headers: new Headers(init.headers) };
};

const TESTS = [
    { name: 'PHP version', status: 'ok', message: 'PHP 8.3.4' },
    { name: 'Config folder writable', status: 'fail', message: 'config/ is not writable.' },
];
const PRECHECK = { state: 'unconfigured', version: '1.2.0', tests: TESTS };
const BODY = { serviceLogin: 'ctpassstore-api', servicePassword: 'svc-Pass-1', oauthClientId: 'client-7', oauthClientSecret: 'oauth-Secret-1' };
const DONE = { instanceUrl: 'https://ct.example', oauthClientId: 'client-7', version: '1.2.0', tests: TESTS, cleanupToken: 'cron-Token-1' };

describe('getSetup', () => {
    it('GET /v1/setup without Authorization and without cookies, even with a token', async () => {
        fetchMock.mockResolvedValue(json(200, PRECHECK));
        await api('tok-123').getSetup();
        const { url, init, headers } = lastCall();
        expect(url).toBe('https://pw.example/backend/v1/setup');
        expect(init.method).toBe('GET');
        expect(headers.has('Authorization')).toBe(false);
        expect(init.credentials).toBe('omit');
        expect(init.body).toBeUndefined();
    });

    it('gives state, version and tests, and nothing else of the answer', async () => {
        fetchMock.mockResolvedValue(json(200, { ...PRECHECK, extra: 'x', tests: [{ ...TESTS[0], more: 1 }, TESTS[1]] }));
        expect(await api().getSetup()).toEqual(PRECHECK);
    });

    it.each([
        ['another state', { ...PRECHECK, state: 'configured' }],
        ['no version', { ...PRECHECK, version: '' }],
        ['a numeric version', { ...PRECHECK, version: 1 }],
        ['tests that are no list', { ...PRECHECK, tests: {} }],
        ['a test with another status', { ...PRECHECK, tests: [{ name: 'x', status: 'warn', message: 'm' }] }],
        ['a test without message', { ...PRECHECK, tests: [{ name: 'x', status: 'ok' }] }],
        ['an array', [PRECHECK]],
    ])('an answer with %s is unexpected', async (_name, body) => {
        fetchMock.mockResolvedValue(json(200, body));
        await expect(api().getSetup()).rejects.toBeInstanceOf(UnexpectedResponse);
    });

    it('only 200 counts', async () => {
        fetchMock.mockResolvedValue(json(201, PRECHECK));
        await expect(api().getSetup()).rejects.toMatchObject({ name: 'UnexpectedResponse', status: 201 });
    });

    it('an HTML page is unexpected; a problem is a BackendProblem', async () => {
        fetchMock.mockResolvedValue(new Response('<html>hi</html>', { status: 200, headers: { 'Content-Type': 'text/html' } }));
        await expect(api().getSetup()).rejects.toBeInstanceOf(UnexpectedResponse);
        fetchMock.mockResolvedValue(problem(409, 'already-configured'));
        await expect(api().getSetup()).rejects.toMatchObject({ name: 'BackendProblem', slug: 'already-configured', status: 409 });
    });
});

describe('postSetup', () => {
    it('sends no Authorization header, no cookies, and exactly the four fields', async () => {
        fetchMock.mockResolvedValue(json(201, DONE));
        await api('tok-123').postSetup({ ...BODY, extra: 'x' } as typeof BODY);
        const { url, init, headers } = lastCall();
        expect(url).toBe('https://pw.example/backend/v1/setup');
        expect(init.method).toBe('POST');
        expect(headers.has('Authorization')).toBe(false);
        expect(headers.get('Content-Type')).toBe('application/json');
        expect(init.credentials).toBe('omit');
        expect(JSON.parse(init.body as string)).toEqual(BODY);
        // The instance is the browser's Origin header, never a field of ours.
        expect(headers.has('Origin')).toBe(false);
    });

    it('gives the 201 answer with the cleanup token, and nothing else of it', async () => {
        fetchMock.mockResolvedValue(json(201, { ...DONE, extra: 'x' }));
        expect(await api().postSetup(BODY)).toEqual(DONE);
    });

    it.each([
        ['200 instead of 201', 200, DONE],
        ['no cleanup token', 201, { ...DONE, cleanupToken: undefined }],
        ['an empty cleanup token', 201, { ...DONE, cleanupToken: '' }],
        ['no instance', 201, { ...DONE, instanceUrl: '' }],
        ['a numeric client id', 201, { ...DONE, oauthClientId: 7 }],
        ['no version', 201, { ...DONE, version: undefined }],
        ['malformed tests', 201, { ...DONE, tests: [{ name: 'x' }] }],
    ])('an answer with %s is unexpected', async (_name, status, body) => {
        fetchMock.mockResolvedValue(json(status, body));
        await expect(api().postSetup(BODY)).rejects.toBeInstanceOf(UnexpectedResponse);
    });

    it('422 setup-check-failed carries the tests', async () => {
        fetchMock.mockResolvedValue(problem(422, 'setup-check-failed', { tests: TESTS }));
        const error = (await api().postSetup(BODY).catch((e: unknown) => e)) as BackendProblem;
        expect(error).toBeInstanceOf(BackendProblem);
        expect(error).toMatchObject({ slug: 'setup-check-failed', status: 422, tests: TESTS });
    });

    it('no secret of the body ends up in an error', async () => {
        for (const answer of [() => problem(502, 'upstream-unavailable'), () => json(201, {}), () => Promise.reject(new TypeError(BODY.servicePassword))]) {
            fetchMock.mockImplementation(async () => answer());
            const error = (await api().postSetup(BODY).catch((e: unknown) => e)) as Error;
            expect(error).toBeInstanceOf(Error);
            const seen = `${error.message} ${String(error.stack)} ${JSON.stringify(error)}`;
            for (const secret of [BODY.servicePassword, BODY.oauthClientSecret]) expect(seen).not.toContain(secret);
        }
        expect(await api().postSetup(BODY).catch((e: unknown) => e)).toBeInstanceOf(BackendUnreachable);
    });
});
