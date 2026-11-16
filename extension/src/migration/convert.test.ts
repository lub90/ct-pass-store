import * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import { SettingsSchema } from '../model/schemas';
import { adminCandidates, convertSettings, machineClientsOf } from './convert';

const key = (byte: number) => btoa(String.fromCharCode(...new Array<number>(32).fill(byte)));
const KEY_A = key(1);
const KEY_B = key(2);
const KEY_C = key(3);
const client = (id: string, keys: string[] = [KEY_A]) => ({ id, name: id, publicKeys: keys, permissions: ['entries:read'], createdAt: '2026-01-02' });
const old = { requirePasswordForPasswordChange: true, allowCustomPassword: false, adminUsers: [1, 2], readAccessUsers: [3], passwordLength: 16, backendUrl: 'https://x.example/api', machineClients: [] as unknown[] };

describe('convertSettings', () => {
    it('converts to layout 2 and passes SettingsSchema', () => {
        const r = convertSettings(old);
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(v.safeParse(SettingsSchema, r.settings).success).toBe(true);
        expect(r.settings).toEqual({ schema: 2, revision: 1, requirePasswordForPasswordChange: true, allowCustomPassword: false, passwordLength: 16 });
        expect(r.oldBackendUrl).toBe('https://x.example/api');
        expect(r.raisedLength).toBe(false);
    });
    it.each([[8, 12, true], [11, 12, true], [12, 12, false], [64, 64, false], [70, 64, false], [200, 64, false]])('length %i -> %i (raised %s)', (from, to, raised) => {
        const r = convertSettings({ ...old, passwordLength: from });
        expect(r.ok && r.settings.passwordLength).toBe(to);
        expect(r.ok && r.raisedLength).toBe(raised);
    });
    it('keeps the booleans', () => {
        const r = convertSettings({ ...old, requirePasswordForPasswordChange: false, allowCustomPassword: true });
        expect(r.ok && [r.settings.requirePasswordForPasswordChange, r.settings.allowCustomPassword]).toEqual([false, true]);
    });
    it('drops retired and unknown keys, and no backendUrl/oauthClientId', () => {
        const r = convertSettings({ ...old, oauthClientId: 'x', texts: { de: {} }, extra: 1, ['__proto__']: { polluted: true } });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        for (const k of ['adminUsers', 'readAccessUsers', 'machineClients', 'backendUrl', 'oauthClientId', 'extra', 'texts']) expect(r.settings).not.toHaveProperty(k);
        expect(Object.getPrototypeOf(r.settings)).toBe(Object.prototype);
        expect(Object.keys(r.settings).sort()).toEqual(['allowCustomPassword', 'passwordLength', 'requirePasswordForPasswordChange', 'revision', 'schema']);
    });
    it('does not leak a real __proto__ key from parsed JSON', () => {
        const r = convertSettings(JSON.parse(JSON.stringify(old).replace('{', '{"__proto__":{"x":1},')));
        expect(r.ok && (r.settings as Record<string, unknown>).x).toBeFalsy();
    });
    it('oldBackendUrl is null when empty', () => {
        const r = convertSettings({ ...old, backendUrl: '' });
        expect(r.ok && r.oldBackendUrl).toBeNull();
    });
    it('reports stable problems', () => {
        expect(convertSettings(null)).toEqual({ ok: false, problem: 'not-an-object' });
        expect(convertSettings([])).toEqual({ ok: false, problem: 'not-an-object' });
        expect(convertSettings('x')).toEqual({ ok: false, problem: 'not-an-object' });
        expect(convertSettings({ ...old, passwordLength: 4 })).toEqual({ ok: false, problem: 'password-length' });
        expect(convertSettings({ ...old, passwordLength: 'x' })).toEqual({ ok: false, problem: 'invalid-old-settings', field: 'passwordLength' });
        const missing: Record<string, unknown> = { ...old };
        delete missing.allowCustomPassword;
        expect(convertSettings(missing)).toEqual({ ok: false, problem: 'invalid-old-settings', field: 'allowCustomPassword' });
    });
});

describe('adminCandidates', () => {
    it('splits present and missing, unique, in order, calling exists per id', async () => {
        const calls: number[] = [];
        const r = await adminCandidates({ ...old, adminUsers: [5, 2, 5, 9, 2] }, async (id) => { calls.push(id); return id !== 9; });
        expect(r).toEqual({ present: [5, 2], missing: [9] });
        expect(calls).toEqual([5, 2, 9]);
    });
    it('returns empty for an invalid old value without calling exists', async () => {
        let called = false;
        const r = await adminCandidates({ adminUsers: [1] }, async () => { called = true; return true; });
        expect(r).toEqual({ present: [], missing: [] });
        expect(called).toBe(false);
    });
});

describe('machineClientsOf', () => {
    it('moves valid clients', () => {
        const r = machineClientsOf({ ...old, machineClients: [client('one', [KEY_A]), client('two', [KEY_B])] });
        expect(r.valid.map((c) => c.id)).toEqual(['one', 'two']);
        expect(r.dropped).toEqual([]);
    });
    it('drops invalid entries with reason', () => {
        const bad = { ...client('bad'), publicKeys: ['short'] };
        const r = machineClientsOf({ ...old, machineClients: [client('okay', [KEY_B]), bad, 'garbage'] });
        expect(r.valid.map((c) => c.id)).toEqual(['okay']);
        expect(r.dropped).toEqual([{ client: bad, reason: 'invalid' }, { client: 'garbage', reason: 'invalid' }]);
    });
    it('drops every member of a duplicate id or shared key set', () => {
        const d1 = client('dup', [KEY_A]);
        const d2 = client('dup', [KEY_B]);
        const s1 = client('sh1', [KEY_C]);
        const s2 = client('sh2', [KEY_C]);
        const fine = client('fine', [key(4)]);
        const r = machineClientsOf({ ...old, machineClients: [d1, d2, s1, s2, fine] });
        expect(r.valid.map((c) => c.id)).toEqual(['fine']);
        expect(r.dropped.map((d) => d.reason)).toEqual(['conflict', 'conflict', 'conflict', 'conflict']);
    });
    it('returns empty lists for missing, non-array or unreadable settings', () => {
        for (const o of [{ ...old, machineClients: undefined }, { ...old, machineClients: {} }, null, 'x', {}]) {
            expect(machineClientsOf(o)).toEqual({ valid: [], dropped: [] });
        }
    });
});
