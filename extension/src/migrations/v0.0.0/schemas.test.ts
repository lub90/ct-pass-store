import * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import { OldSettingsSchema, SetupCompletedSchema } from './schemas';

const old = { requirePasswordForPasswordChange: true, allowCustomPassword: false, adminUsers: [1, 2], readAccessUsers: [3], passwordLength: 8, backendUrl: 'https://x.example/api' };
const ok = (schema: v.GenericSchema, value: unknown) => v.safeParse(schema, value).success;

describe('old layout schemas', () => {
    it('accepts old settings, with and without machineClients', () => {
        expect(ok(OldSettingsSchema, old)).toBe(true);
        expect(ok(OldSettingsSchema, { ...old, machineClients: [{ id: 'a' }, 'garbage'] })).toBe(true);
    });
    it.each([
        ['passwordLength below 8', { passwordLength: 7 }],
        ['fractional passwordLength', { passwordLength: 8.5 }],
        ['non-boolean flag', { allowCustomPassword: 'yes' }],
        ['adminUsers with zero', { adminUsers: [0] }],
        ['adminUsers with a string', { adminUsers: ['1'] }],
        ['readAccessUsers not an array', { readAccessUsers: 3 }],
        ['backendUrl not a string', { backendUrl: 5 }],
        ['machineClients not an array', { machineClients: {} }],
    ])('rejects %s', (_n, patch) => {
        expect(ok(OldSettingsSchema, { ...old, ...patch })).toBe(false);
    });
    it('checks setupCompleted', () => {
        expect(ok(SetupCompletedSchema, { setupCompleted: true })).toBe(true);
        expect(ok(SetupCompletedSchema, { setupCompleted: 'true' })).toBe(false);
    });
});
