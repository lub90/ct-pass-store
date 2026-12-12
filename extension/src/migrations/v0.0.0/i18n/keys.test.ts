/**
 * The migration's texts (namespace `migration`) follow the rules of the core message files (`src/i18n/keys.test.ts`),
 * and every key the folder names exists in the merged messages.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import coreDe from '@/i18n/de';
import coreEn from '@/i18n/en';
import { mergeMessages } from '@/i18n';
import texts from '.';

const FOLDER = path.resolve(import.meta.dirname, '..');
const { de, en } = texts;

function keys(obj: Record<string, unknown>, prefix = ''): string[] {
    return Object.entries(obj).flatMap(([k, v]) =>
        typeof v === 'object' && v !== null ? keys(v as Record<string, unknown>, `${prefix}${k}.`) : [`${prefix}${k}`],
    );
}

const at = (messages: object, key: string): unknown =>
    key.split('.').reduce<unknown>((o, k) => (typeof o === 'object' && o !== null ? (o as Record<string, unknown>)[k] : undefined), messages);

function sources(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return sources(full);
        return /\.(ts|vue)$/.test(entry.name) && !entry.name.endsWith('.test.ts') ? [full] : [];
    });
}

/** The keys `text` names: the argument of each `t('…')` and every string starting with `migration.`; a template key up to its first `${`. */
export function namedKeys(text: string): { key: string; prefix: boolean }[] {
    const literals = [...text.matchAll(/\bt\(\s*(['"`])([^'"`]+)\1/g), ...text.matchAll(/(['"`])(migration\.[^'"`]+)\1/g)].map((m) => m[2]!);
    return [...new Set(literals)].map((k) => (k.includes('${') ? { key: k.slice(0, k.indexOf('${')).replace(/\.$/, ''), prefix: true } : { key: k, prefix: false }));
}

describe('the migration\'s message files', () => {
    it('hold the namespace migration only', () => {
        expect(Object.keys(de)).toEqual(['migration']);
        expect(Object.keys(en)).toEqual(['migration']);
    });
    it('have the same keys in de and en', () => {
        expect(keys(en).sort()).toEqual(keys(de).sort());
    });
    it('name an encrypted upload (SFTP or FTPS), never plain FTP (operator guide, „Hosting the backend“)', () => {
        const value = (messages: Record<string, unknown>, key: string): string => String(key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], messages));
        for (const messages of [de, en]) for (const key of keys(messages)) expect(value(messages, key), key).not.toMatch(/\bFTP\b/);
    });
    it('use one apostrophe in English: the typographic ’, like the “ ” quotes', () => {
        for (const key of keys(en)) expect(at(en, key), key).not.toContain("'");
    });
    it('have no empty messages', () => {
        for (const messages of [de, en]) for (const key of keys(messages)) expect(at(messages, key), key).not.toBe('');
    });
    it('never say the setup assistant isn’t there yet', () => {
        for (const key of keys(de)) expect(String(at(de, key)), key).not.toMatch(/sobald es ihn gibt|Einrichtungsassistent[^.]*es gibt ihn noch nicht/);
        for (const key of keys(en)) expect(String(at(en, key)), key).not.toMatch(/setup assistant[^.]*(once it’s available|isn’t available yet)/);
    });
    it('finds the keys a source names (self-check)', () => {
        expect(namedKeys("t('migration.a', { n }) t(`migration.steps.${step}`) texts: { x: 'migration.b' } it('is a test')")).toEqual([
            { key: 'migration.a', prefix: false },
            { key: 'migration.steps', prefix: true },
            { key: 'migration.b', prefix: false },
        ]);
    });
    it('every key the folder uses exists', () => {
        const merged = mergeMessages({ de: coreDe, en: coreEn }, [texts]).de;
        const named = sources(FOLDER).flatMap((f) => namedKeys(fs.readFileSync(f, 'utf8')).map((k) => ({ ...k, file: path.relative(FOLDER, f) })));
        expect(named.filter((k) => k.key.startsWith('migration.')).length).toBeGreaterThan(50);
        const missing = named.filter(({ key, prefix }) => {
            const value = at(merged, key);
            return prefix ? typeof value !== 'object' || value === null : typeof value !== 'string';
        });
        expect(missing).toEqual([]);
    });
});
