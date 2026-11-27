import { afterEach, describe, expect, it } from 'vitest';
import { asText, spyStorage, type StorageSpy } from './storage-spy';

let spy: StorageSpy | undefined;
afterEach(() => spy?.restore());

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

    it('falls back to String() when JSON is empty or throws', () => {
        const cyclic: { self?: unknown; toString(): string } = { toString: () => 'cyclic-x' };
        cyclic.self = cyclic;
        expect(asText(cyclic)).toBe('cyclic-x');
        expect(asText(undefined)).toBe('undefined');
    });
});
