import { describe, expect, it } from 'vitest';
import { isCurrentLayoutSettings, isOutdatedLayout } from './layout';

describe('isOutdatedLayout', () => {
    it('is true for adminUsers without schema', () => expect(isOutdatedLayout({ adminUsers: [] }, ['settings'])).toBe(true));
    it('is true for readAccessUsers without schema', () => expect(isOutdatedLayout({ readAccessUsers: [] }, [])).toBe(true));
    it('is true for a setupCompleted category', () => expect(isOutdatedLayout(undefined, ['setupCompleted'])).toBe(true));
    it('is false for a v2 value', () => expect(isOutdatedLayout({ schema: 2, revision: 1, passwordLength: 12 }, ['settings', 'access'])).toBe(false));
    // Extension spec 6.3, one rule with the migration's support: a `schema` key doesn't make a value with the old person lists new.
    it('is true for an old value with a planted schema key, numeric or not', () => {
        expect(isOutdatedLayout({ schema: 'x', adminUsers: [1] }, ['settings'])).toBe(true);
        expect(isOutdatedLayout({ schema: 2, revision: 1, adminUsers: [] }, ['settings', 'access'])).toBe(true);
        expect(isOutdatedLayout({ schema: 2, readAccessUsers: [3] }, ['settings'])).toBe(true);
    });
    it('is false for nothing or junk', () => {
        expect(isOutdatedLayout(undefined, [])).toBe(false);
        expect(isOutdatedLayout(null, [])).toBe(false);
        expect(isOutdatedLayout([], [])).toBe(false);
        expect(isOutdatedLayout({ other: 1 }, [])).toBe(false);
        expect(isOutdatedLayout({ schema: 'x' }, [])).toBe(false);
    });
});

describe('isCurrentLayoutSettings', () => {
    it('is a numeric schema without the old person lists', () => {
        expect(isCurrentLayoutSettings({ schema: 2, revision: 1 })).toBe(true);
        expect(isCurrentLayoutSettings({ schema: 2, adminUsers: [] })).toBe(false);
        expect(isCurrentLayoutSettings({ schema: 2, readAccessUsers: [] })).toBe(false);
        expect(isCurrentLayoutSettings({ schema: '2' })).toBe(false);
        expect(isCurrentLayoutSettings({ adminUsers: [] })).toBe(false);
        expect(isCurrentLayoutSettings(null)).toBe(false);
        expect(isCurrentLayoutSettings([{ schema: 2 }])).toBe(false);
        expect(isCurrentLayoutSettings('{"schema":2}')).toBe(false);
    });
});
