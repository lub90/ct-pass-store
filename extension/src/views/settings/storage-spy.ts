/**
 * Test-only spy (imported by tests only): what a mounted run writes to Web Storage, whether it opens IndexedDB or the
 * Cache API, whether it sets a cookie, and what it logs. `restore()` puts everything back; call it in `finally` or `afterEach`.
 */
import { expect, vi } from 'vitest';
import { LOGIN_KEY, TOKEN_KEY } from '../../backend/auth';

const CONSOLE_METHODS = ['log', 'info', 'warn', 'error', 'debug', 'trace', 'table', 'dir', 'assert', 'group', 'groupCollapsed'] as const;

/** The keys `Auth` itself keeps in the browser's storage: the page-login record and the backend token (spec E8). */
export const AUTH_KEYS = [LOGIN_KEY, TOKEN_KEY];

/** vue-router keeps its scroll positions (route paths and offsets) in `sessionStorage` (accepted risk #77). */
export const ROUTER_SCROLL_KEY = 'vue-router:scroll';

/**
 * One logged argument as text. An `Error` shows its stack, its own enumerable properties, its `cause` chain and an
 * `AggregateError`'s `errors`; an `Error`, `Map` or `Set` (which `JSON.stringify` makes `{}`) shows its content at any
 * depth of an object or array.
 */
export function asText(a: unknown): string {
    return text(a, new WeakSet());
}

function text(a: unknown, seen: WeakSet<object>): string {
    if (typeof a === 'string') return a;
    if (a instanceof Error) return errorText(a, seen);
    const replacer = (_key: string, value: unknown) => {
        if (typeof value === 'bigint') return `${value}n`;
        if (value instanceof Error) return errorText(value, seen);
        if (typeof value !== 'object' || value === null) return value;
        if (seen.has(value)) return '[Circular]';
        seen.add(value);
        if (value instanceof Map || value instanceof Set) return [String(value), ...value];
        return value;
    };
    try {
        const json = JSON.stringify(a, replacer);
        return json === undefined || json === '{}' ? String(a) : json;
    } catch {
        return String(a);
    }
}

function errorText(error: Error, seen: WeakSet<object>): string {
    if (seen.has(error)) return `${error.name}: ${error.message}`;
    seen.add(error);
    const parts = [`${error.name}: ${error.message} ${error.stack ?? ''}`];
    const own = Object.entries(error);
    if (own.length > 0) parts.push(`properties: ${text(Object.fromEntries(own), seen)}`);
    if (error.cause !== undefined) parts.push(`cause: ${text(error.cause, seen)}`);
    if (error instanceof AggregateError) parts.push(...error.errors.map((e: unknown) => `error: ${text(e, seen)}`));
    return parts.join(' ');
}

export type StorageSpy = {
    writes: () => { key: string; value: string }[];
    idbOpened: () => number;
    cookiesSet: () => string[];
    cachesOpened: () => number;
    logged: () => string[];
    restore: () => void;
};

/**
 * Spies on `Storage.prototype.setItem` and the console; replaces `indexedDB` and `caches` with stubs and swallows
 * `document.cookie` writes, so none of them reaches the test environment.
 */
export function spyStorage(): StorageSpy {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const consoles = CONSOLE_METHODS.map((m) => vi.spyOn(console, m));
    const cookie = vi.spyOn(Document.prototype, 'cookie', 'set').mockImplementation(() => {});
    const idb = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
    const open = vi.fn();
    const deleteDatabase = vi.fn();
    Object.defineProperty(globalThis, 'indexedDB', { configurable: true, writable: true, value: { open, deleteDatabase } });
    const cachesBefore = Object.getOwnPropertyDescriptor(globalThis, 'caches');
    const openCache = vi.fn(async () => ({}));
    Object.defineProperty(globalThis, 'caches', { configurable: true, writable: true, value: { open: openCache } });
    return {
        writes: () => setItem.mock.calls.map(([key, value]) => ({ key: String(key), value: String(value) })),
        idbOpened: () => open.mock.calls.length,
        cookiesSet: () => cookie.mock.calls.map(([value]) => String(value)),
        cachesOpened: () => openCache.mock.calls.length,
        logged: () => consoles.flatMap((spy) => spy.mock.calls.map((call) => call.map(asText).join(' '))),
        restore: () => {
            setItem.mockRestore();
            for (const spy of consoles) spy.mockRestore();
            cookie.mockRestore();
            restoreGlobal('indexedDB', idb);
            restoreGlobal('caches', cachesBefore);
        },
    };
}

function restoreGlobal(name: string, descriptor: PropertyDescriptor | undefined): void {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete (globalThis as Record<string, unknown>)[name];
}

/** Every key and value now in `storage`, however it got there (`setItem` or property assignment). */
function entries(storage: Storage): { key: string; value: string }[] {
    return Array.from({ length: storage.length }, (_, i) => storage.key(i)!).map((key) => ({ key, value: storage.getItem(key)! }));
}

/**
 * After a run: `setItem` wrote only `AUTH_KEYS`, `sessionStorage` holds only those and `ROUTER_SCROLL_KEY`,
 * `localStorage` stays empty, IndexedDB and the Cache API were never opened, no cookie was set, and no write, stored
 * value, log line or value left in `authStorage` (the harness's stand-in for `sessionStorage`, given to `Auth`) contains one of `secrets`.
 * Known limit: a property-assigned write that is removed again before the end is not seen by the end-state check.
 */
export function expectNoSecretLeak(
    spy: StorageSpy,
    { secrets, authStorage }: { secrets: string[]; authStorage: { writes: { key: string; value: string }[]; map: Map<string, string> } },
): void {
    expect(secrets.length).toBeGreaterThan(0);
    for (const secret of secrets) expect(secret.length).toBeGreaterThan(0);
    const leaks = (text: string) => secrets.some((secret) => text.includes(secret));
    expect(spy.writes().filter((w) => !AUTH_KEYS.includes(w.key))).toEqual([]);
    expect(spy.writes().filter((w) => leaks(w.value))).toEqual([]);
    expect(entries(window.localStorage)).toEqual([]);
    const session = entries(window.sessionStorage);
    expect(session.filter((e) => !AUTH_KEYS.includes(e.key) && e.key !== ROUTER_SCROLL_KEY)).toEqual([]);
    expect(session.filter((e) => leaks(e.value))).toEqual([]);
    expect(spy.idbOpened()).toBe(0);
    expect(spy.cachesOpened()).toBe(0);
    expect(spy.cookiesSet()).toEqual([]);
    expect(spy.logged().filter(leaks)).toEqual([]);
    expect(authStorage.writes.filter((w) => !AUTH_KEYS.includes(w.key))).toEqual([]);
    expect([...authStorage.writes.map((w) => w.value), ...authStorage.map.values()].filter(leaks)).toEqual([]);
}
