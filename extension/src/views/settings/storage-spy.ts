/**
 * Test-only spy (imported by tests only): what a mounted run writes to Web Storage, whether it opens IndexedDB, and what
 * it logs. `restore()` puts everything back; call it in `finally` or `afterEach`.
 */
import { vi } from 'vitest';

const CONSOLE_METHODS = ['log', 'info', 'warn', 'error', 'debug'] as const;

const asText = (a: unknown): string => (typeof a === 'string' ? a : (JSON.stringify(a) ?? String(a)));

export function spyStorage(): { writes: () => { key: string; value: string }[]; idbOpened: () => number; logged: () => string[]; restore: () => void } {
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
