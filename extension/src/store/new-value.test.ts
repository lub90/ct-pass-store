import { describe, expect, it } from 'vitest';
import { asNewValue } from './new-value';

const settings = { schema: 2, revision: 3, requirePasswordForPasswordChange: true, allowCustomPassword: false, passwordLength: 16 };
const client = (id: string, name: string) => ({ id, name, publicKeys: ['AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'], permissions: ['entries:read'], createdAt: '2026-11-01' });
const access = (clients: unknown[]) => ({ schema: 2, revision: 1, groups: {}, machineClients: clients });

describe('asNewValue settings', () => {
    it('strips the retired v1 keys and removes trailing slashes of backendUrl', () => {
        const r = asNewValue('settings', { ...settings, backendUrl: 'https://pw.example//', adminUsers: [1], readAccessUsers: [2], machineClients: [], future: 1 }, null);
        expect(r).toEqual({ ok: true, value: { ...settings, backendUrl: 'https://pw.example', future: 1 } });
    });

    it('does not change the value it is given', () => {
        const next = { ...settings, adminUsers: [1] };
        asNewValue('settings', next, null);
        expect(next.adminUsers).toEqual([1]);
    });

    it.each([
        ['an invisible character', 'https://pw\u200B.example', 'backendUrl-invisible'],
        ['an IDN host', 'https://p\u0430ypal.example', 'backendUrl-host'],
        ['a percent escape in the host', 'https://pw%2Eexample', 'backendUrl-host'],
        ['a host the browser rewrites', 'https://0x7f000001', 'backendUrl-host'],
    ])('refuses a new backendUrl with %s', (_n, backendUrl, key) => {
        expect(asNewValue('settings', { ...settings, backendUrl }, null)).toEqual({ ok: false, problem: { key } });
        expect(asNewValue('settings', { ...settings, backendUrl }, { backendUrl: 'https://other.example' })).toEqual({ ok: false, problem: { key } });
    });

    it('keeps the stored backendUrl as it is, compared without trailing slashes', () => {
        const stored = 'https://p\u0430ypal.example/';
        const r = asNewValue('settings', { ...settings, backendUrl: 'https://p\u0430ypal.example//' }, { backendUrl: stored });
        expect(r).toEqual({ ok: true, value: { ...settings, backendUrl: 'https://p\u0430ypal.example' } });
    });

    it('accepts a value without backendUrl', () => {
        expect(asNewValue('settings', settings, { backendUrl: 'https://pw.example' }).ok).toBe(true);
    });
});

describe('asNewValue access', () => {
    it('refuses a new client name with bidi controls', () => {
        expect(asNewValue('access', access([client('abc', 'evil\u202Eexe.')]), null)).toEqual({ ok: false, problem: { key: 'clientName-bidi', clientId: 'abc' } });
    });

    it('refuses a changed name with bidi controls, also when another client had that name', () => {
        const stored = access([client('abc', 'old'), client('xyz', 'x\u202Ey')]);
        expect(asNewValue('access', access([client('abc', 'x\u202Ey')]), stored)).toEqual({ ok: false, problem: { key: 'clientName-bidi', clientId: 'abc' } });
    });

    it('keeps a stored name with bidi controls as it is (compared trimmed, like the read)', () => {
        const stored = access([client('abc', ' x\u202Ey ')]);
        const next = access([client('abc', 'x\u202Ey')]);
        expect(asNewValue('access', next, stored)).toEqual({ ok: true, value: next });
    });

    it('accepts names without bidi controls', () => {
        const next = access([client('abc', 'Report')]);
        expect(asNewValue('access', next, null)).toEqual({ ok: true, value: next });
    });
});
