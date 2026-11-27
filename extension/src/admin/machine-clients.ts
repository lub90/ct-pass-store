/**
 * The rules of „Zugriff“ and the client form (spec 4.7), without the pages. Keys and clients are checked exactly like
 * the backend reads them (backend spec 3.2, `model/machine-clients.ts`, pinned by `shared/access-client-cases.json`),
 * so the backend never disables a client the extension saved. Public keys are never logged.
 */
import forge from 'node-forge';
import { decodeKey, isCalendarDate, PERMISSION_READ_ENTRIES, phpTrim, readMachineClients, type ClientReason } from '../model/machine-clients';
import type { AccessV2, MachineClient } from '../model/schemas';

/** An entry the backend would disable, with its reasons in the backend's order. */
export interface ClientIssue {
    index: number;
    /** The raw id, if it is a string. */
    id?: string;
    reasons: ClientReason[];
}

const MAX_ID = 40;
const MIN_ID = 3;
const UMLAUTS: Record<string, string> = { ä: 'ae', ö: 'oe', ü: 'ue', Ä: 'Ae', Ö: 'Oe', Ü: 'Ue', ß: 'ss', ẞ: 'Ss' };

/**
 * An id proposed from a name: lowercase ASCII letters and digits, umlauts written out (ü → ue), other accents dropped
 * (é → e), every other run of characters one `-`, no `-` at either end, at most 40 characters. Shorter than 3: `''`
 * (nothing to propose).
 */
export function slugFromName(name: string): string {
    const slug = name
        .replace(/[äöüÄÖÜßẞ]/g, (c) => UMLAUTS[c] ?? '')
        .normalize('NFKD')
        .replace(/\p{M}/gu, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, MAX_ID)
        .replace(/-+$/, '');
    return slug.length >= MIN_ID ? slug : '';
}

/**
 * The 32 bytes of an Ed25519 public key pasted as base64 or base64url (backend spec 3.2: canonical, after trimming
 * what PHP's `trim()` trims), else `null`.
 */
export function parsePublicKey(text: string): Uint8Array | null {
    const raw = decodeKey(text);
    if (raw === null) return null;
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

/**
 * Every entry the backend would disable if this list were stored: duplicate ids (all of them), a key shared between
 * clients (all of them), no keys, and the other reasons of backend spec 3.2. Empty: the backend enables every entry.
 */
export function validateClients(clients: readonly unknown[]): ClientIssue[] {
    return readMachineClients([...clients])
        .entries.filter((e) => e.reasons.length > 0)
        .map((e) => (e.id === undefined ? { index: e.index, reasons: e.reasons } : { index: e.index, id: e.id, reasons: e.reasons }));
}

/**
 * Today as `YYYY-MM-DD` in the admin's own time zone (`createdAt` of a new client): the date they see on their
 * calendar. The backend only checks that it is a real date, so a day off near midnight UTC does no harm.
 */
export function todayIso(now: Date): string {
    const pad = (n: number, width: number) => String(n).padStart(width, '0');
    return `${pad(now.getFullYear(), 4)}-${pad(now.getMonth() + 1, 2)}-${pad(now.getDate(), 2)}`;
}

/**
 * The group's page in ChurchTools, from the ChurchTools base URL and the group id only (nothing stored is put into the
 * link). `null` if the base isn't a plain http(s) URL or the id no positive safe integer.
 */
export function groupPageUrl(base: string, groupId: number): string | null {
    const root = pageRoot(base, groupId);
    return root === null ? null : `${root}/groups/${groupId}/dashboard`;
}

/** The person's page in ChurchTools, built like `groupPageUrl`. */
export function personPageUrl(base: string, personId: number): string | null {
    const root = pageRoot(base, personId);
    return root === null ? null : `${root}/persons/${personId}`;
}

function pageRoot(base: string, id: number): string | null {
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    if (/[?#]/.test(base)) return null;
    let url: URL;
    try {
        url = new URL(base);
    } catch {
        return null;
    }
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username !== '' || url.password !== '') return null;
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

/** SHA-256 (FIPS 180-4) through node-forge, synchronous so the page can show fingerprints without waiting for WebCrypto. */
export function sha256(data: Uint8Array): Uint8Array {
    const md = forge.md.sha256.create();
    // Bytes become a binary string in chunks, so a large input cannot overflow the argument limit of fromCharCode.
    for (let i = 0; i < data.length; i += 8192) md.update(String.fromCharCode(...data.subarray(i, i + 8192)), 'raw');
    const digest = md.digest().getBytes();
    return Uint8Array.from(digest, (c) => c.charCodeAt(0));
}

/** Length of a key fingerprint: 16 base64url characters, 96 bits. */
export const FINGERPRINT_LENGTH = 16;

/**
 * A short fingerprint of a public key: the first 16 characters of base64url(SHA-256(the 32 key bytes)). The same
 * whatever encoding was pasted, so an admin can compare it with the service's own key (spec 4.7 says how).
 */
export function keyFingerprint(bytes: Uint8Array): string {
    const b64 = btoa(String.fromCharCode(...sha256(bytes)));
    return b64.replace(/\+/g, '-').replace(/\//g, '_').slice(0, FINGERPRINT_LENGTH);
}

/** What the page shows of a stored entry, whatever its shape. Unchecked data: shown as plain text only. */
export interface EntryInfo {
    /** Cut to 60 characters. */
    name?: string;
    canRead: boolean;
    /** As stored if it is a real date, else cut to 60 characters (show it isolated then). */
    createdAt?: string;
    createdAtIsDate?: boolean;
    /** A positive safe integer (a ChurchTools person ID); anything else is ignored. */
    createdBy?: number;
    /** One per stored key: its fingerprint, or `null` if it isn't a valid key. */
    fingerprints: (string | null)[];
}

const MAX_SHOWN = 60;
/** At most `max` characters (UTF-16 units), with „…“ when cut. */
export const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}…` : text);

export function describeEntry(raw: unknown): EntryInfo {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { canRead: false, fingerprints: [] };
    const e = raw as Record<string, unknown>;
    const keys = Array.isArray(e.publicKeys) ? (e.publicKeys as unknown[]) : [];
    const by = e.createdBy;
    return {
        ...(typeof e.name === 'string' ? { name: cut(e.name, MAX_SHOWN) } : {}),
        canRead: Array.isArray(e.permissions) && e.permissions.includes(PERMISSION_READ_ENTRIES),
        ...(typeof e.createdAt === 'string' ? { createdAt: isCalendarDate(e.createdAt) ? e.createdAt : cut(e.createdAt, MAX_SHOWN), createdAtIsDate: isCalendarDate(e.createdAt) } : {}),
        ...(typeof by === 'number' && Number.isSafeInteger(by) && by > 0 ? { createdBy: by } : {}),
        fingerprints: keys.map((k) => {
            const bytes = typeof k === 'string' ? parsePublicKey(k) : null;
            return bytes ? keyFingerprint(bytes) : null;
        }),
    };
}

/**
 * Indices (in `list`) of the entries the backend disables now but would enable once the entries at `drop` are gone:
 * removing one of two entries with the same id, or one of two clients sharing a key, turns the other one on.
 */
export function newlyEnabled(list: readonly unknown[], drop: readonly number[]): number[] {
    const before = new Set(readMachineClients([...list]).entries.filter((e) => e.reasons.length === 0).map((e) => e.index));
    const remaining = list.map((_, i) => i).filter((i) => !drop.includes(i));
    return readMachineClients(remaining.map((i) => list[i]))
        .entries.filter((e) => e.reasons.length === 0)
        .map((e) => remaining[e.index]!)
        .filter((i) => !before.has(i));
}


/**
 * The empty client the form starts from: no permission until it is turned on, `createdAt` today (local),
 * `createdBy` the logged-in person (left out, never `null`, without one).
 */
export function draftClient(personId: number | null, now: Date): MachineClient {
    return { id: '', name: '', publicKeys: [''], permissions: [], createdAt: todayIso(now), ...(personId === null ? {} : { createdBy: personId }) };
}

/** The value as stored: name and keys of the client at `index` trimmed like the backend trims them; nothing else. */
export function finalizeClient(value: AccessV2, index: number): AccessV2 {
    return {
        ...value,
        machineClients: value.machineClients.map((c, i) => (i === index ? { ...c, name: phpTrim(c.name), publicKeys: c.publicKeys.map(phpTrim) } : c)),
    };
}
