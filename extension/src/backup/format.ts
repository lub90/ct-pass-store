import * as v from 'valibot';
import { AccessSchema, EncryptionSettingsSchema, PasswordEntrySchema, SCHEMA_VERSION, SettingsSchema } from '@/model/schemas';
import type { CategoryName } from '@/setup/rights';
import { VALUE_LIMIT } from '@/store/repository';
import type { OutdatedBackup } from './outdated';

/** The backup file (wizard spec 8.1): the stored values of the four categories as they are, without ChurchTools IDs. No secret is in it. */

export type BackupLayout = 'v2' | 'old';
export type BackupCategory = CategoryName | 'setupCompleted';

export const FORMAT = 'ctpassstore-backup';
export const FORMAT_VERSION = 1;
/** Restore reads at most this many characters. */
export const MAX_TEXT_LENGTH = 20 * 1024 * 1024;

export interface BackupFile {
    format: typeof FORMAT;
    formatVersion: 1;
    layout: BackupLayout;
    createdAt: string;
    instance: string;
    extensionVersion: string;
    categories: Partial<Record<BackupCategory, unknown[]>>;
}
/** Same shape; the values are the validated outputs of the schemas. */
export type ParsedBackup = BackupFile;

export interface BackupMeta {
    layout: BackupLayout;
    createdAt: Date | string;
    /** The instance's host, or a URL of it. */
    instance: string;
    extensionVersion: string;
}

export type BackupProblem = {
    kind: 'not-json' | 'not-a-backup' | 'newer-format' | 'newer-schema' | 'unsupported-format' | 'invalid';
    category?: BackupCategory;
    index?: number;
    /** `invalid` because the category holds differing values where one is expected (resolve the duplicates first). */
    duplicates?: true;
};
export type ReadResult = { ok: true; file: ParsedBackup } | { ok: false; problem: BackupProblem };

function hostOf(instance: string): string {
    if (instance.includes('://')) {
        try {
            return new URL(instance).host;
        } catch {
            /* fall through */
        }
    }
    return instance;
}

export function buildBackup(meta: BackupMeta, categories: Partial<Record<BackupCategory, unknown[]>>): BackupFile {
    return {
        format: FORMAT,
        formatVersion: FORMAT_VERSION,
        layout: meta.layout,
        createdAt: meta.createdAt instanceof Date ? meta.createdAt.toISOString() : meta.createdAt,
        instance: hostOf(meta.instance),
        extensionVersion: meta.extensionVersion,
        categories,
    };
}

const two = (n: number) => String(n).padStart(2, '0');

/** `ctpassstore-backup-<host>-<YYYY-MM-DD>.json`, with the date of the operator's local day. */
export function backupFileName(instance: string, date: Date): string {
    const host = hostOf(instance).replace(/[^A-Za-z0-9.-]/g, '_');
    return `ctpassstore-backup-${host}-${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}.json`;
}

const V2_SCHEMAS: Partial<Record<BackupCategory, v.GenericSchema>> = {
    settings: SettingsSchema,
    access: AccessSchema,
    encryptionSettings: EncryptionSettingsSchema,
    passwordStore: PasswordEntrySchema,
};

/**
 * Categories that hold one value. Identical duplicates (the spec keeps duplicates; real instances have harmless ones)
 * collapse into one; differing ones are refused (the restore would show and grant only one of them).
 */
export const SINGLE: readonly BackupCategory[] = ['settings', 'access', 'encryptionSettings'];

/** JSON with object keys sorted at every level (array order kept): equal for values with the same content. */
export function canonicalJson(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
    if (typeof value === 'object' && value !== null) {
        const record = value as Record<string, unknown>;
        const keys = Object.keys(record)
            .filter((k) => record[k] !== undefined)
            .sort();
        return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(record[k])}`).join(',')}}`;
    }
    return JSON.stringify(value) ?? 'null';
}

/** The values with identical ones (same content, any key order) collapsed into the first of them, in order. */
export function collapseIdentical(values: readonly unknown[]): unknown[] {
    const seen = new Set<string>();
    return values.filter((value) => {
        const key = canonicalJson(value);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const own = (o: Record<string, unknown>, key: string): unknown => (Object.hasOwn(o, key) ? o[key] : undefined);
const invalid = (category?: BackupCategory, index?: number): ReadResult => ({
    ok: false,
    problem: { kind: 'invalid', ...(category !== undefined && { category }), ...(index !== undefined && { index }) },
});

/**
 * Checks the whole file; nothing is returned as usable unless every value passed its schema and `settings`, `access`
 * and `encryptionSettings` hold at most one distinct value each (identical duplicates are returned as one).
 * A file of an outdated installation (`layout: 'old'`) is read with the schemas of `outdated` only; without it, it is
 * `unsupported-format` once its header is checked, before any value is read.
 */
export function readBackup(text: string, outdated?: Pick<OutdatedBackup, 'schemas'>): ReadResult {
    if (text.length > MAX_TEXT_LENGTH) return invalid();
    let root: unknown;
    try {
        root = JSON.parse(text);
    } catch {
        return { ok: false, problem: { kind: 'not-json' } };
    }
    if (!isRecord(root) || own(root, 'format') !== FORMAT) return { ok: false, problem: { kind: 'not-a-backup' } };

    const formatVersion = own(root, 'formatVersion');
    if (typeof formatVersion !== 'number' || !Number.isInteger(formatVersion) || formatVersion < 1) return invalid();
    if (formatVersion > FORMAT_VERSION) return { ok: false, problem: { kind: 'newer-format' } };

    const layout = own(root, 'layout');
    const createdAt = own(root, 'createdAt');
    const instance = own(root, 'instance');
    const extensionVersion = own(root, 'extensionVersion');
    const categories = own(root, 'categories');
    if (layout !== 'v2' && layout !== 'old') return invalid();
    if (typeof createdAt !== 'string' || typeof instance !== 'string' || typeof extensionVersion !== 'string') return invalid();
    if (!isRecord(categories)) return invalid();

    const schemas = layout === 'v2' ? V2_SCHEMAS : outdated?.schemas;
    if (schemas === undefined) return { ok: false, problem: { kind: 'unsupported-format' } };
    const out: Partial<Record<BackupCategory, unknown[]>> = {};
    for (const name of Object.keys(categories)) {
        const schema = Object.hasOwn(schemas, name) ? schemas[name as BackupCategory] : undefined;
        if (!schema) return invalid(name as BackupCategory);
        const values = categories[name];
        if (!Array.isArray(values)) return invalid(name as BackupCategory);
        const category = name as BackupCategory;
        const validated: unknown[] = [];
        for (const [index, value] of values.entries()) {
            if (layout === 'v2' && (category === 'settings' || category === 'access') && isRecord(value)) {
                const schemaOfValue = own(value, 'schema');
                if (typeof schemaOfValue === 'number' && schemaOfValue > SCHEMA_VERSION) {
                    return { ok: false, problem: { kind: 'newer-schema', category, index } };
                }
            }
            if (JSON.stringify(value).length > VALUE_LIMIT) return invalid(category, index);
            const result = v.safeParse(schema, value);
            if (!result.success) return invalid(category, index);
            validated.push(result.output);
        }
        if (SINGLE.includes(category)) {
            const distinct = collapseIdentical(validated);
            if (distinct.length > 1) return { ok: false, problem: { kind: 'invalid', category, duplicates: true } };
            out[category] = distinct;
        } else out[category] = validated;
    }
    return { ok: true, file: { format: FORMAT, formatVersion: 1, layout, createdAt, instance, extensionVersion, categories: out } };
}
