import { describe, expect, it } from 'vitest';
import de from './de';
import en from './en';

function keys(obj: Record<string, unknown>, prefix = ''): string[] {
    return Object.entries(obj).flatMap(([k, v]) =>
        typeof v === 'object' && v !== null ? keys(v as Record<string, unknown>, `${prefix}${k}.`) : [`${prefix}${k}`],
    );
}

describe('message files', () => {
    it('have the same keys in de and en', () => {
        expect(keys(en).sort()).toEqual(keys(de).sort());
    });
    it('use one apostrophe in English: the typographic ’, like the “ ” quotes', () => {
        for (const key of keys(en)) {
            const value = key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], en);
            expect(value, key).not.toContain("'");
        }
    });
    it('have no empty messages', () => {
        for (const messages of [de, en]) {
            for (const key of keys(messages)) {
                const value = key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], messages);
                expect(value, key).not.toBe('');
            }
        }
    });
    it('never say the setup assistant isn’t there yet: it is (wizard spec part A); only migration and backup are to come', () => {
        const value = (messages: Record<string, unknown>, key: string): string => String(key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], messages));
        for (const key of keys(de)) expect(value(de, key), key).not.toMatch(/sobald es ihn gibt|Einrichtungsassistent[^.]*es gibt ihn noch nicht/);
        for (const key of keys(en)) expect(value(en, key), key).not.toMatch(/setup assistant[^.]*(once it’s available|isn’t available yet)/);
    });
});
