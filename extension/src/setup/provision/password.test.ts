import { describe, expect, it, vi } from 'vitest';
import { generateServicePassword } from './password';

/** Randomness that hands out the given bytes in order, as many per call as asked for (then repeats from the start). */
function bytes(sequence: number[]) {
    let i = 0;
    return vi.fn((n: number) => Uint8Array.from({ length: n }, () => sequence[i++ % sequence.length]!));
}

describe('generateServicePassword', () => {
    it('has 32 characters from A-Z, a-z and 0-9, each class at least once', () => {
        const password = generateServicePassword();
        expect(password).toMatch(/^[A-Za-z0-9]{32}$/);
        expect(password).toMatch(/[A-Z]/);
        expect(password).toMatch(/[a-z]/);
        expect(password).toMatch(/[0-9]/);
    });

    it('10,000 samples never contain ctpassstore or api (any case) and always have all three classes', () => {
        for (let i = 0; i < 10_000; i++) {
            const password = generateServicePassword();
            expect(password).toMatch(/^[A-Za-z0-9]{32}$/);
            expect(/[A-Z]/.test(password) && /[a-z]/.test(password) && /[0-9]/.test(password)).toBe(true);
            expect(password.toLowerCase()).not.toContain('api');
            expect(password.toLowerCase()).not.toContain('ctpassstore');
        }
    });

    it('uses the injected randomness: byte b gives character b mod 62 of A-Za-z0-9', () => {
        // 0 → A, 26 → a, 52 → 0, 1 → B, 63 → B (63 mod 62), 247 → 247 mod 62 = 61 → 9.
        const random = bytes([0, 26, 52, 1, 63, 247]);
        const password = generateServicePassword(random);
        expect(password).toBe('Aa0BB9'.repeat(6).slice(0, 32));
        expect(random).toHaveBeenCalled();
    });

    it('rejects bytes from 248 on (rejection sampling: 248 = 4 × 62, no bias)', () => {
        const random = bytes([248, 0, 255, 26, 250, 52]);
        expect(generateServicePassword(random)).toBe('Aa0'.repeat(11).slice(0, 32));
    });

    it('draws a new password when one lacks a class or contains a forbidden part', () => {
        // First 32 accepted bytes: all "A" (no lower case, no digit) → drawn again; then "api…" → again; then fine.
        const sequence = [...Array<number>(32).fill(0), 26 + 0, 26 + 15, 26 + 8, ...Array<number>(29).fill(52), ...Array.from({ length: 32 }, (_, i) => [0, 27, 53][i % 3]!)];
        const password = generateServicePassword(bytes(sequence));
        expect(password).toBe('Ab1'.repeat(11).slice(0, 32));
    });

    it('gives up with an error that holds no candidate when the randomness never yields a valid password', () => {
        const random = bytes([0]);
        const error = (() => {
            try {
                generateServicePassword(random);
            } catch (e) {
                return e as Error;
            }
            return null;
        })();
        expect(error).toBeInstanceOf(Error);
        expect(error!.message).not.toMatch(/A{8}/);
    });

    it('defaults to crypto.getRandomValues', () => {
        const spy = vi.spyOn(globalThis.crypto, 'getRandomValues');
        try {
            generateServicePassword();
            expect(spy).toHaveBeenCalled();
        } finally {
            spy.mockRestore();
        }
    });
});
