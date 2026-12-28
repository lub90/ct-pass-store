import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SetupDone } from '@/backend/api';
import { BackendConfigError, BackendProblem, UnexpectedResponse } from '@/backend/problems';
import { createFakeBackend } from '@/dev/fake-backend';
import { bindingCheck, precheck } from './connect';

const TYPE = 'https://github.com/lub90/ct-pass-store/blob/main/backend/docs/problems.md';
const BASE = 'https://pw.example/backend';
const json = (status: number, body: unknown, contentType = 'application/json') =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': contentType } });
const problem = (status: number, slug: string, detail = 'd') =>
    json(status, { type: `${TYPE}#${slug}`, title: 't', status, detail }, 'application/problem+json');
const ok = (name: string) => ({ name, status: 'ok', message: `${name} is fine.` });
const answer = (version = '1.2.0', tests: unknown[] = [ok('PHP version'), ok('Config folder writable')]) => json(200, { state: 'unconfigured', version, tests });

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('precheck (GET /v1/setup, wizard spec 5 step 2)', () => {
    it('ok: a CtPassStore backend in setup mode, same MAJOR.MINOR, every check passed', async () => {
        fetchMock.mockResolvedValue(answer('1.2.7'));
        expect(await precheck(BASE, '1.2.0')).toEqual({ kind: 'ok' });
        expect(fetchMock.mock.calls[0]![0]).toBe(`${BASE}/v1/setup`);
    });

    it('build metadata is ignored', async () => {
        fetchMock.mockResolvedValue(answer('1.2.0+abc1234-dirty'));
        expect(await precheck(BASE, '1.2.3')).toEqual({ kind: 'ok' });
    });

    it('409 already-configured is configured (reconnect)', async () => {
        fetchMock.mockResolvedValue(problem(409, 'already-configured'));
        expect(await precheck(BASE, '1.2.0')).toEqual({ kind: 'configured' });
    });

    it('500 misconfigured is misconfigured, with the technical detail', async () => {
        fetchMock.mockResolvedValue(problem(500, 'misconfigured', 'config/credentials.php can\'t be loaded.'));
        expect(await precheck(BASE, '1.2.0')).toEqual({ kind: 'misconfigured', detail: 'config/credentials.php can\'t be loaded.' });
    });

    it.each([
        ['an HTML page', () => new Response('<html>Welcome</html>', { status: 200, headers: { 'Content-Type': 'text/html' } })],
        ['an HTML 404', () => new Response('<html>Not found</html>', { status: 404, headers: { 'Content-Type': 'text/html' } })],
        ['JSON of something else', () => json(200, { hello: 'world' })],
        ['another state', () => json(200, { state: 'configured', version: '1.2.0', tests: [] })],
        ['a problem of another kind', () => problem(404, 'not-found')],
        ['a 500 that is not misconfigured', () => problem(500, 'internal-error')],
    ])('%s is not a CtPassStore backend', async (_name, make) => {
        fetchMock.mockImplementation(async () => make());
        expect((await precheck(BASE, '1.2.0')).kind).toBe('not-ctpassstore');
    });

    it('a failed connection (certificate, DNS, CORS, timeout: the browser does not tell them apart) is certificate', async () => {
        fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
        expect(await precheck(BASE, '1.2.0')).toEqual({ kind: 'certificate' });
    });

    it.each([
        ['1.3.0', '1.2.4'],
        ['2.2.0', '1.2.0'],
        ['1.2', '1.2.0'],
        ['nonsense', '1.2.0'],
    ])('backend %s against extension %s is version, naming the backend version', async (backend, extension) => {
        fetchMock.mockResolvedValue(answer(backend, [{ name: 'PHP version', status: 'fail', message: 'old' }]));
        // The version comes before the checks: another version's checks mean nothing here.
        expect(await precheck(BASE, extension)).toEqual({ kind: 'version', detail: backend });
    });

    it('a 429 (the host or a proxy) is no verdict about the backend: it rejects', async () => {
        const answering = (error: Error) => () => ({ getSetup: () => Promise.reject(error) });
        await expect(precheck('https://pw.example', '0.1.0', answering(new UnexpectedResponse(429)))).rejects.toMatchObject({ status: 429 });
        await expect(precheck('https://pw.example', '0.1.0', answering(new BackendProblem('too-many-attempts', 429)))).rejects.toMatchObject({ status: 429 });
        expect(await precheck('https://pw.example', '0.1.0', answering(new UnexpectedResponse(502)))).toEqual({ kind: 'not-ctpassstore' });
    });

    it('a failed check is tests, every failed check in order with its message', async () => {
        fetchMock.mockResolvedValue(
            answer('1.2.0', [
                { name: 'PHP version', status: 'fail', message: 'PHP 8.1' },
                ok('Cache folder'),
                { name: 'Config folder writable', status: 'fail', message: 'no' },
            ]),
        );
        expect(await precheck(BASE, '1.2.0')).toEqual({ kind: 'tests', failed: [{ name: 'PHP version', message: 'PHP 8.1' }, { name: 'Config folder writable', message: 'no' }] });
    });

    it('sends no token: the backend API it makes carries none', async () => {
        fetchMock.mockResolvedValue(answer());
        await precheck(BASE, '1.2.0');
        expect(new Headers((fetchMock.mock.calls[0]![1] as RequestInit).headers).has('Authorization')).toBe(false);
    });

    it('an address that is not https is refused before any request', async () => {
        await expect(precheck('http://pw.example', '1.2.0')).rejects.toBeInstanceOf(BackendConfigError);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('works with a passed-in backend (the fake): unconfigured, configured, misconfigured', async () => {
        expect(await precheck(BASE, '1.0.0', () => createFakeBackend({ unconfigured: true }))).toEqual({ kind: 'ok' });
        expect(await precheck(BASE, '1.0.0', () => createFakeBackend())).toEqual({ kind: 'configured' });
        const broken = createFakeBackend({ unconfigured: true });
        broken.failNext('misconfigured', 500, { detail: 'credentials.php is broken' });
        expect(await precheck(BASE, '1.0.0', () => broken)).toEqual({ kind: 'misconfigured', detail: 'credentials.php is broken' });
        expect(await precheck(BASE, '1.0.0', () => createFakeBackend({ unconfigured: true, failingPrechecks: ['Log folder'] }))).toEqual({
            kind: 'tests',
            failed: [{ name: 'Log folder', message: expect.any(String) }],
        });
        expect(await precheck(BASE, '1.1.0', () => createFakeBackend({ unconfigured: true }))).toEqual({ kind: 'version', detail: '1.0.0' });
    });
});

describe('bindingCheck (wizard spec 5 step 9)', () => {
    const done: SetupDone = { instanceUrl: 'https://ct.example', oauthClientId: 'client-7', version: '1.2.0', tests: [], cleanupToken: 'cron' };
    const expected = { instanceOrigin: 'https://ct.example', oauthClientId: 'client-7' };

    it('is true when instance and client are exactly ours', () => {
        expect(bindingCheck(done, expected)).toBe(true);
    });

    it.each([
        ['another instance', { instanceUrl: 'https://other.example' }],
        ['our instance with a trailing slash', { instanceUrl: 'https://ct.example/' }],
        ['our instance in other case', { instanceUrl: 'https://CT.example' }],
        ['our instance with a port', { instanceUrl: 'https://ct.example:443' }],
        ['our instance over http', { instanceUrl: 'http://ct.example' }],
        ['another client', { oauthClientId: 'client-8' }],
        ['our client with a space', { oauthClientId: 'client-7 ' }],
        ['an empty client', { oauthClientId: '' }],
    ])('is false for %s', (_name, change) => {
        expect(bindingCheck({ ...done, ...change }, expected)).toBe(false);
    });

    it('is false when our own values are empty, even if the answer matches them', () => {
        expect(bindingCheck({ ...done, instanceUrl: '', oauthClientId: '' }, { instanceOrigin: '', oauthClientId: '' })).toBe(false);
    });
});
