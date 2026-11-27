import { describe, expect, it } from 'vitest';
import de from './de';
import en from './en';
import { mergeMessages } from '.';

describe('message entry', () => {
    it('merges an extra namespace and refuses one that exists', () => {
        const merged = mergeMessages({ de, en }, [{ de: { extra: { a: 'A' } }, en: { extra: { a: 'a' } } }]);
        expect(merged.de).toMatchObject({ setup: de.setup, extra: { a: 'A' } });
        expect(merged.en).toMatchObject({ setup: en.setup, extra: { a: 'a' } });
        expect(de).not.toHaveProperty('extra');
        expect(() => mergeMessages({ de, en }, [{ de: { setup: {} }, en: { setup: {} } }])).toThrow('message namespace setup exists');
        const twice = { de: { extra: {} }, en: { extra: {} } };
        expect(() => mergeMessages({ de, en }, [twice, twice])).toThrow('message namespace extra exists');
    });
});
