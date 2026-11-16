import { describe, expect, it } from 'vitest';
import type { CtValue, Permissions } from '@/ct/types';
import { BackupUnreadableError, collectBackup } from '@/backup/collect';
import { createFakeChurchTools } from '@/dev/fake-churchtools';
import { loadMigrationFacts } from '@/migration/facts';
import { ChurchToolsKv } from '@/store/churchtools-kv';
import { MemoryKv } from '@/store/memory-kv';
import { ExtensionStore } from '@/store/repository';
import { isLayout2Settings, isOldLayout } from './layout';

describe('isOldLayout', () => {
    it('is true for adminUsers without schema', () => expect(isOldLayout({ adminUsers: [] }, ['settings'])).toBe(true));
    it('is true for readAccessUsers without schema', () => expect(isOldLayout({ readAccessUsers: [] }, [])).toBe(true));
    it('is true for a setupCompleted category', () => expect(isOldLayout(undefined, ['setupCompleted'])).toBe(true));
    it('is false for a v2 value', () => expect(isOldLayout({ schema: 2, revision: 1, passwordLength: 12 }, ['settings', 'access'])).toBe(false));
    // F4: one rule with the migration (Review Focus 1): a `schema` key doesn't make a value with the old person lists new.
    it('is true for an old value with a planted schema key, numeric or not', () => {
        expect(isOldLayout({ schema: 'x', adminUsers: [1] }, ['settings'])).toBe(true);
        expect(isOldLayout({ schema: 2, revision: 1, adminUsers: [] }, ['settings', 'access'])).toBe(true);
        expect(isOldLayout({ schema: 2, readAccessUsers: [3] }, ['settings'])).toBe(true);
    });
    it('is false for nothing or junk', () => {
        expect(isOldLayout(undefined, [])).toBe(false);
        expect(isOldLayout(null, [])).toBe(false);
        expect(isOldLayout([], [])).toBe(false);
        expect(isOldLayout({ other: 1 }, [])).toBe(false);
        expect(isOldLayout({ schema: 'x' }, [])).toBe(false);
    });
});

describe('isLayout2Settings', () => {
    it('is a numeric schema without the old person lists', () => {
        expect(isLayout2Settings({ schema: 2, revision: 1 })).toBe(true);
        expect(isLayout2Settings({ schema: 2, adminUsers: [] })).toBe(false);
        expect(isLayout2Settings({ schema: 2, readAccessUsers: [] })).toBe(false);
        expect(isLayout2Settings({ schema: '2' })).toBe(false);
        expect(isLayout2Settings({ adminUsers: [] })).toBe(false);
        expect(isLayout2Settings(null)).toBe(false);
        expect(isLayout2Settings([{ schema: 2 }])).toBe(false);
        expect(isLayout2Settings('{"schema":2}')).toBe(false);
    });
});

/**
 * F4: the three call sites that tell the layouts apart (startup, the backup's `layout`, the migration's facts) agree
 * on the same stored values. `kind`: what the newest `settings` value is.
 */
describe('the layout call sites agree (F4)', () => {
    const MODULE = 7;
    const OPERATOR = 1;
    const NONE: Permissions = {
        view: true,
        'create custom category': true,
        'view custom category': [],
        'edit custom category': [],
        'delete custom category': [],
        'view custom data': [],
        'create custom data': [],
        'edit custom data': [],
        'delete custom data': [],
    };
    const V2 = { schema: 2, revision: 1, requirePasswordForPasswordChange: true, allowCustomPassword: false, passwordLength: 12 };
    const OLD = { requirePasswordForPasswordChange: true, allowCustomPassword: false, adminUsers: [1], readAccessUsers: [], passwordLength: 10, backendUrl: 'https://old.example' };
    const TABLE: { name: string; value: unknown; kind: 'old' | 'v2' | 'neither' }[] = [
        { name: 'layout 2', value: V2, kind: 'v2' },
        { name: 'layout 1', value: OLD, kind: 'old' },
        { name: 'layout 1 with a planted numeric schema', value: { ...OLD, schema: 2 }, kind: 'old' },
        { name: 'layout 1 with a planted non-numeric schema', value: { ...OLD, schema: 'x' }, kind: 'old' },
        { name: 'only readAccessUsers', value: { readAccessUsers: [2] }, kind: 'old' },
        { name: 'layout 2 with a leftover adminUsers', value: { ...V2, adminUsers: [] }, kind: 'old' },
        { name: 'a non-numeric schema alone', value: { schema: 'x' }, kind: 'neither' },
        { name: 'an object without either', value: { other: 1 }, kind: 'neither' },
        { name: 'an array', value: [OLD], kind: 'neither' },
        { name: 'a number', value: 5, kind: 'neither' },
    ];

    async function sites(value: unknown, marker: boolean) {
        const names = ['settings', 'encryptionSettings', 'passwordStore', ...(marker ? ['setupCompleted'] : [])];
        const categories = names.map((name, i) => ({ id: 11 + i, name, shorty: name }));
        // An older value below the newest: every site reads the highest value ID.
        const values: CtValue[] = [
            { id: 100, dataCategoryId: 11, value: JSON.stringify(value === V2 ? OLD : V2) },
            { id: 101, dataCategoryId: 11, value: JSON.stringify(value) },
        ];
        const ct = createFakeChurchTools({
            moduleKey: 'ctpassstore',
            moduleId: MODULE,
            currentPersonId: OPERATOR,
            persons: [{ id: OPERATOR, firstName: 'Olga', lastName: 'Operator' }],
            groups: [],
            categories,
            values,
            permissions: { ...NONE, 'view custom category': categories.map((c) => c.id), 'view custom data': categories.map((c) => c.id) },
            superAdminIds: [OPERATOR],
        });
        const context = { moduleId: MODULE, me: { id: OPERATOR, name: 'Olga Operator' } };
        const kv = new MemoryKv({ settings: [JSON.stringify(value === V2 ? OLD : V2), JSON.stringify(value)], ...(marker ? { setupCompleted: [] } : {}) });
        const startup = (await new ExtensionStore(kv).readStartup()).oldLayout;
        // Two settings values (one of each layout) never pass the restore's reader: the refusal carries the layout (I3).
        const collected = await collectBackup(ct, context, OPERATOR, new Date(), 'ct.example').catch((e: unknown) => {
            if (e instanceof BackupUnreadableError) return e;
            throw e;
        });
        const backup = collected.layout === 'old';
        const facts = await loadMigrationFacts(ct, new ExtensionStore(new ChurchToolsKv(ct, 'ctpassstore')), context);
        return { startup, backup, settingsIsV2: facts.settingsIsV2 };
    }

    it.each(TABLE)('$name', async ({ value, kind }) => {
        const plain = await sites(value, false);
        expect(plain).toEqual({ startup: kind === 'old', backup: kind === 'old', settingsIsV2: kind === 'v2' });
        expect(isOldLayout(value, ['settings'])).toBe(kind === 'old');
        expect(isLayout2Settings(value)).toBe(kind === 'v2');
        // The marker makes every site see the old layout; the facts still say whether `settings` is layout 2.
        const marked = await sites(value, true);
        expect(marked).toEqual({ startup: true, backup: true, settingsIsV2: kind === 'v2' });
    });
});
