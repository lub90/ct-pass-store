/**
 * Test-only spy (imported by tests only): what a mounted run writes to Web Storage, whether it opens IndexedDB, and what
 * it logs. `restore()` puts everything back; call it in `finally` or `afterEach`.
 */
import { expect, vi } from 'vitest';
import { LOGIN_KEY, TOKEN_KEY } from '../../backend/auth';

const CONSOLE_METHODS = ['log', 'info', 'warn', 'error', 'debug'] as const;

/** The keys `Auth` itself keeps in the browser's storage: the page-login record and the backend token (spec E8). */
export const AUTH_KEYS = [LOGIN_KEY, TOKEN_KEY];

/** One logged argument as text; an `Error`, `Map` or `Set` (which `JSON.stringify` makes `{}`) shows its content. */
export function asText(a: unknown): string {
    if (typeof a === 'string') return a;
    if (a instanceof Error) return `${a.name}: ${a.message} ${a.stack ?? ''}`;
    if (a instanceof Map || a instanceof Set) return `${String(a)} ${JSON.stringify([...a])}`;
    try {
        const json = JSON.stringify(a);
        return json === undefined || json === '{}' ? String(a) : json;
    } catch {
        return String(a);
    }
}

export type StorageSpy = { writes: () => { key: string; value: string }[]; idbOpened: () => number; logged: () => string[]; restore: () => void };

export function spyStorage(): StorageSpy {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const consoles = CONSOLE_METHODS.map((m) => vi.spyOn(console, m));
    const idb = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
    const open = vi.fn();
    const deleteDatabase = vi.fn();
    Object.defineProperty(globalThis, 'indexedDB', { configurable: true, writable: true, value: { open, deleteDatabase } });
    return {
        writes: () => setItem.mock.calls.map(([key, value]) => ({ key: String(key), value: String(value) })),
        idbOpened: () => open.mock.calls.length,
        logged: () => consoles.flatMap((spy) => spy.mock.calls.map((call) => call.map(asText).join(' '))),
        restore: () => {
            setItem.mockRestore();
            for (const spy of consoles) spy.mockRestore();
            if (idb) Object.defineProperty(globalThis, 'indexedDB', idb);
            else delete (globalThis as { indexedDB?: unknown }).indexedDB;
        },
    };
}

/**
 * After a run: Web Storage got only `AUTH_KEYS`, IndexedDB was never opened, and no write, log line or value left in
 * `authStorage` (the harness's stand-in for `sessionStorage`, given to `Auth`) contains one of `secrets`.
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
    expect(spy.idbOpened()).toBe(0);
    expect(spy.logged().filter(leaks)).toEqual([]);
    expect(authStorage.writes.filter((w) => !AUTH_KEYS.includes(w.key))).toEqual([]);
    expect([...authStorage.writes.map((w) => w.value), ...authStorage.map.values()].filter(leaks)).toEqual([]);
}
