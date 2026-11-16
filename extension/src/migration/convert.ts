import * as v from 'valibot';
import { OldSettingsSchema } from '../model/old-layout';
import { conflictingClients, MachineClientSchema, PASSWORD_LENGTH, SCHEMA_VERSION } from '../model/schemas';
import type { MachineClient, SettingsV2 } from '../model/schemas';

/** Stable keys the UI maps to texts; no free text here. */
export type ConvertProblem = 'not-an-object' | 'password-length' | 'invalid-old-settings';

export type ConvertResult =
    | { ok: true; settings: SettingsV2; oldBackendUrl: string | null; raisedLength: boolean }
    | { ok: false; problem: ConvertProblem; field?: string };

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const own = (o: Record<string, unknown>, key: string): unknown => (Object.prototype.hasOwnProperty.call(o, key) ? o[key] : undefined);

/** Old `settings` (layout 1) to layout 2 without `backendUrl` (written in the last step). Copies named fields only. */
export function convertSettings(old: unknown): ConvertResult {
    if (!isObject(old)) return { ok: false, problem: 'not-an-object' };
    const length = own(old, 'passwordLength');
    if (typeof length === 'number' && Number.isFinite(length) && length < 8) return { ok: false, problem: 'password-length' };
    const parsed = v.safeParse(OldSettingsSchema, old);
    if (!parsed.success) {
        const first = parsed.issues[0]?.path?.[0]?.key;
        return { ok: false, problem: 'invalid-old-settings', ...(typeof first === 'string' ? { field: first } : {}) };
    }
    const o = parsed.output;
    const passwordLength = Math.min(PASSWORD_LENGTH.max, Math.max(PASSWORD_LENGTH.min, o.passwordLength));
    return {
        ok: true,
        settings: {
            schema: SCHEMA_VERSION,
            revision: 1,
            requirePasswordForPasswordChange: o.requirePasswordForPasswordChange,
            allowCustomPassword: o.allowCustomPassword,
            passwordLength,
        },
        oldBackendUrl: o.backendUrl === '' ? null : o.backendUrl,
        raisedLength: passwordLength > o.passwordLength,
    };
}

/** The old admin IDs (unique, in order), split by whether the person still exists. Never adds a missing person. */
export async function adminCandidates(old: unknown, exists: (personId: number) => Promise<boolean>): Promise<{ present: number[]; missing: number[] }> {
    const parsed = v.safeParse(OldSettingsSchema, old);
    if (!parsed.success) return { present: [], missing: [] };
    const present: number[] = [];
    const missing: number[] = [];
    for (const id of new Set(parsed.output.adminUsers)) (await exists(id) ? present : missing).push(id);
    return { present, missing };
}

export interface DroppedClient {
    client: unknown;
    reason: 'invalid' | 'conflict';
}

/** Old machine clients the new schema accepts, and those dropped (invalid, or every member of a duplicate id / shared key set). */
export function machineClientsOf(old: unknown): { valid: MachineClient[]; dropped: DroppedClient[] } {
    const parsed = v.safeParse(OldSettingsSchema, old);
    const list = parsed.success ? parsed.output.machineClients : undefined;
    if (!Array.isArray(list)) return { valid: [], dropped: [] };
    const candidates: { raw: unknown; client: MachineClient | null }[] = list.map((raw) => {
        const r = v.safeParse(MachineClientSchema, raw);
        return { raw, client: r.success ? r.output : null };
    });
    const wellFormed = candidates.flatMap((c) => (c.client ? [c.client] : []));
    const conflicts = conflictingClients(wellFormed);
    const valid: MachineClient[] = [];
    const dropped: DroppedClient[] = [];
    let i = 0;
    for (const c of candidates) {
        if (!c.client) dropped.push({ client: c.raw, reason: 'invalid' });
        else if (conflicts.has(i++)) dropped.push({ client: c.raw, reason: 'conflict' });
        else valid.push(c.client);
    }
    return { valid, dropped };
}
