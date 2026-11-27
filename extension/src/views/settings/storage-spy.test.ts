import { afterEach, describe, expect, it, vi } from 'vitest';
import { TOKEN_KEY } from '../../backend/auth';
import { asText, expectNoSecretLeak, ROUTER_SCROLL_KEY, spyStorage, type StorageSpy } from './storage-spy';

const SECRET = 'x-secret-leak';

let spy: StorageSpy | undefined;
afterEach(() => {
    spy?.restore();
    spy = undefined;
    window.localStorage.clear();
    window.sessionStorage.clear();
});

/** `expectNoSecretLeak` over `spy` with `SECRET` and an empty stand-in for the harness's `sessionStorage`. */
function check(s: StorageSpy): void {
    expectNoSecretLeak(s, { secrets: [SECRET], authStorage: { writes: [], map: new Map() } });
}

describe('storage spy (self-check)', () => {
    it('sees a secret inside a logged Error, Map or Set, and in a plain object', () => {
        spy = spyStorage();
        console.error(new Error('x-secret-1'));
        console.warn('failed:', new Map([['k', 'x-secret-2']]));
        console.info(new Set(['x-secret-3']));
        console.log({ nested: 'x-secret-4' });
        const lines = spy.logged();
        for (const secret of ['x-secret-1', 'x-secret-2', 'x-secret-3', 'x-secret-4']) expect(lines.some((l) => l.includes(secret)), secret).toBe(true);
    });

    it('sees a secret logged with trace, table, dir, assert, group or groupCollapsed', () => {
        spy = spyStorage();
        console.trace('x-console-1');
        console.table([{ password: 'x-console-2' }]);
        console.dir({ password: 'x-console-3' });
        console.assert(false, 'x-console-4');
        console.group('x-console-5');
        console.groupEnd();
        console.groupCollapsed('x-console-6');
        console.groupEnd();
        const lines = spy.logged();
        for (const secret of ['x-console-1', 'x-console-2', 'x-console-3', 'x-console-4', 'x-console-5', 'x-console-6']) expect(lines.some((l) => l.includes(secret)), secret).toBe(true);
    });

    it('spies on each console output method itself (Node routes some through log/warn/error, a browser does not)', () => {
        spy = spyStorage();
        for (const m of ['log', 'info', 'warn', 'error', 'debug', 'trace', 'table', 'dir', 'assert', 'group', 'groupCollapsed'] as const) {
            expect(vi.isMockFunction(console[m]), m).toBe(true);
        }
    });

    it('sees a secret only in an Error cause, also nested twice, and in an AggregateError', () => {
        expect(asText(new Error('outer', { cause: 'x-cause-1' }))).toContain('x-cause-1');
        expect(asText(new Error('outer', { cause: new Error('mid', { cause: new Error('x-cause-2') }) }))).toContain('x-cause-2');
        expect(asText(new Error('outer', { cause: { body: 'x-cause-3' } }))).toContain('x-cause-3');
        expect(asText(new AggregateError([new Error('x-agg-1'), 'x-agg-2'], 'all failed'))).toContain('x-agg-1');
        expect(asText(new AggregateError([new Error('x-agg-1'), 'x-agg-2'], 'all failed'))).toContain('x-agg-2');
    });

    it('sees an Error, Map or Set at any depth of a logged object or array', () => {
        expect(asText({ error: new Error('x-deep-1') })).toContain('x-deep-1');
        expect(asText([new Error('ok', { cause: 'x-deep-2' })])).toContain('x-deep-2');
        expect(asText({ a: { m: new Map([['k', 'x-deep-3']]) } })).toContain('x-deep-3');
        expect(asText([{ s: new Set(['x-deep-4']) }])).toContain('x-deep-4');
    });

    it('sees a secret in an own property of an Error, also of a nested one', () => {
        expect(asText(Object.assign(new Error('request failed'), { body: 'x-prop-1' }))).toContain('x-prop-1');
        expect(asText({ error: Object.assign(new Error('request failed'), { response: { password: 'x-prop-2' } }) })).toContain('x-prop-2');
    });

    it('survives an Error that is its own cause', () => {
        const error = new Error('x-cyclic');
        error.cause = error;
        expect(asText(error)).toContain('x-cyclic');
    });

    it('sees a secret in a cyclic object, in an Error with a cyclic own property, and next to a BigInt', () => {
        const cyclic: { secret: string; self?: unknown } = { secret: 'x-cycle-1' };
        cyclic.self = cyclic;
        expect(asText(cyclic)).toContain('x-cycle-1');
        expect(asText(cyclic)).toContain('[Circular]');
        const response: { body: string; request?: unknown } = { body: 'x-cycle-2' };
        response.request = { response };
        expect(asText(Object.assign(new Error('request failed'), { response }))).toContain('x-cycle-2');
        expect(asText({ id: 10n, secret: 'x-bigint' })).toContain('x-bigint');
    });

    it('falls back to String() when JSON is empty or throws', () => {
        const broken = { toJSON: () => { throw new Error('no JSON'); }, toString: () => 'broken-x' };
        expect(asText(broken)).toBe('broken-x');
        expect(asText(undefined)).toBe('undefined');
    });
});

describe('expectNoSecretLeak (self-check)', () => {
    it('passes a run that keeps only the backend token in sessionStorage', () => {
        spy = spyStorage();
        window.sessionStorage.setItem(TOKEN_KEY, 'token');
        check(spy);
    });

    it("allows vue-router's scroll positions in sessionStorage", () => {
        spy = spyStorage();
        (window.sessionStorage as unknown as Record<string, string>)[ROUTER_SCROLL_KEY] = JSON.stringify({ '0/setup': { left: 0, top: 0 } });
        check(spy);
    });

    it("reports a secret in vue-router's scroll positions", () => {
        spy = spyStorage();
        (window.sessionStorage as unknown as Record<string, string>)[ROUTER_SCROLL_KEY] = JSON.stringify({ [`0/setup?k=${SECRET}`]: { left: 0, top: 0 } });
        expect(() => check(spy!)).toThrow();
    });

    it("reports vue-router's key in localStorage", () => {
        spy = spyStorage();
        (window.localStorage as unknown as Record<string, string>)[ROUTER_SCROLL_KEY] = '{}';
        expect(() => check(spy!)).toThrow();
    });

    it("reports vue-router's key written with setItem (vue-router assigns it)", () => {
        spy = spyStorage();
        window.sessionStorage.setItem(ROUTER_SCROLL_KEY, '{}');
        expect(() => check(spy!)).toThrow();
    });

    it('reports a key set by property assignment in localStorage', () => {
        spy = spyStorage();
        (window.localStorage as unknown as Record<string, string>)['cps-x'] = 'n';
        expect(() => check(spy!)).toThrow();
    });

    it('reports an unknown key set by property assignment in sessionStorage', () => {
        spy = spyStorage();
        (window.sessionStorage as unknown as Record<string, string>)['cps-x'] = 'n';
        expect(() => check(spy!)).toThrow();
    });

    it('reports a secret assigned to an allowed key in sessionStorage', () => {
        spy = spyStorage();
        (window.sessionStorage as unknown as Record<string, string>)[TOKEN_KEY] = SECRET;
        expect(() => check(spy!)).toThrow();
    });

    it('reports a secret only in a logged Error cause', () => {
        spy = spyStorage();
        console.warn(new Error('pw', { cause: SECRET }));
        expect(() => check(spy!)).toThrow();
    });

    it('reports a cookie write, and the cookie never reaches the document', () => {
        spy = spyStorage();
        document.cookie = 'a=secret';
        expect(() => check(spy!)).toThrow();
        spy.restore();
        spy = undefined;
        expect(document.cookie).toBe('');
    });

    it('reports an opened Cache API cache', async () => {
        spy = spyStorage();
        await caches.open('app-cache');
        expect(() => check(spy!)).toThrow();
    });

    it('restores cookies and caches', () => {
        const before = Object.getOwnPropertyDescriptor(globalThis, 'caches');
        spyStorage().restore();
        expect(Object.getOwnPropertyDescriptor(globalThis, 'caches')).toEqual(before);
        document.cookie = 'restored=1';
        expect(document.cookie).toContain('restored=1');
        document.cookie = 'restored=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
    });
});
