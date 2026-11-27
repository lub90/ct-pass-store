import { describe, expect, it } from 'vitest';
import { MemoryKv } from 'ct-utils';
import { InvalidValueError, ValueTooLargeError } from '@/model/errors';
import type { SettingsV2 } from '@/model/schemas';
import { replaceV000Settings } from './replace-settings';

describe('replaceV000Settings (migration step 9: the old value is replaced in place)', () => {
    const oldText = JSON.stringify({ adminUsers: [1], readAccessUsers: [2], passwordLength: 8, requirePasswordForPasswordChange: true, allowCustomPassword: false });
    const layout2 = { schema: 2 as const, revision: 1, requirePasswordForPasswordChange: true, allowCustomPassword: false, passwordLength: 12 };

    it('updates exactly that value ID and creates no second value', async () => {
        const kv = new MemoryKv({ settings: [oldText] });
        const id = (await kv.values('settings'))[0]!.id;
        await replaceV000Settings(kv, id, layout2);
        const values = await kv.values('settings');
        expect(values.map((v) => v.id)).toEqual([id]);
        expect(JSON.parse(values[0]!.value)).toEqual(layout2);
    });

    it('does not merge the old stored fields: the stored text is the new value only', async () => {
        const kv = new MemoryKv({ settings: [oldText] });
        const id = (await kv.values('settings'))[0]!.id;
        await replaceV000Settings(kv, id, layout2);
        const text = (await kv.values('settings'))[0]!.value;
        expect(text).not.toContain('readAccessUsers');
        expect(text).not.toContain('adminUsers');
        expect(JSON.parse(text)).toEqual(layout2);
    });

    it('refuses an invalid value and writes nothing', async () => {
        const kv = new MemoryKv({ settings: [oldText] });
        const id = (await kv.values('settings'))[0]!.id;
        await expect(replaceV000Settings(kv, id, { ...layout2, passwordLength: 4 })).rejects.toBeInstanceOf(InvalidValueError);
        expect((await kv.values('settings'))[0]!.value).toBe(oldText);
    });

    it('refuses another schema version and writes nothing', async () => {
        const kv = new MemoryKv({ settings: [oldText] });
        const id = (await kv.values('settings'))[0]!.id;
        await expect(replaceV000Settings(kv, id, { ...layout2, schema: 3 } as unknown as SettingsV2)).rejects.toBeInstanceOf(InvalidValueError);
        await expect(replaceV000Settings(kv, id, { ...layout2, schema: 1 } as unknown as SettingsV2)).rejects.toBeInstanceOf(InvalidValueError);
        expect((await kv.values('settings'))[0]!.value).toBe(oldText);
    });

    it('refuses an over-limit value with ValueTooLargeError and writes nothing', async () => {
        const kv = new MemoryKv({ settings: [oldText] });
        const id = (await kv.values('settings'))[0]!.id;
        const huge = { ...layout2, texts: { de: { x: 'y'.repeat(20_000) } } } as unknown as SettingsV2;
        await expect(replaceV000Settings(kv, id, huge)).rejects.toBeInstanceOf(ValueTooLargeError);
        expect((await kv.values('settings'))[0]!.value).toBe(oldText);
    });

    it('refuses a value ID that does not belong to a settings value (no new value is made)', async () => {
        const kv = new MemoryKv({ settings: [oldText] });
        await expect(replaceV000Settings(kv, 9999, layout2)).rejects.toBeInstanceOf(InvalidValueError);
        expect(await kv.values('settings')).toHaveLength(1);
        expect((await kv.values('settings'))[0]!.value).toBe(oldText);
    });

    it.each(['https://x.example/', 'https://x.example//'])('removes trailing slashes of backendUrl %s before storing', async (backendUrl) => {
        const kv = new MemoryKv({ settings: [oldText] });
        const id = (await kv.values('settings'))[0]!.id;
        await replaceV000Settings(kv, id, { ...layout2, backendUrl });
        expect((JSON.parse((await kv.values('settings'))[0]!.value) as SettingsV2).backendUrl).toBe('https://x.example');
    });
});

