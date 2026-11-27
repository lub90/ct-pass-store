/**
 * The migration's hooks (extension spec 12): deleting `src/migrations/v0.0.0/` and every line marked `migration v0.0.0 hook`
 * must leave a working app. So only the listed hook files import from the folder, every such import and every use of an
 * imported name sits on a marked line, the marker appears nowhere else, and no file outside the folder names a key of its
 * texts (namespace `migration`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveImport } from './import-paths';

const SRC = path.resolve(import.meta.dirname, '..');
const EXTENSION = path.resolve(SRC, '..');
const THIS_FILE = 'guards/migration-hooks.test.ts';

const FOLDER = 'migrations/v0.0.0/';
const MARKER = 'migration v0.0.0 hook';

/** The production and dev files that import from the folder, as paths below `src/`. */
export const HOOKS: readonly string[] = ['App.vue', 'backup/outdated.ts', 'dev/services.ts', 'i18n/index.ts', 'setup/SetupView.vue'];
/** Files outside `src/` that carry the marker, as paths below `extension/`. */
const MARKED_ELSEWHERE: readonly string[] = ['e2e/demo.ts'];

const IMPORT = /\bimport\s+(?:type\s+)?([^'";]*?)\s*from\s*['"]([^'"]+)['"]|\bimport\s*\(?\s*['"]([^'"]+)['"]/g;
const FOLDER_PATH_STRING = /['"`](?:@\/|\.{1,2}\/[^'"`]*)migrations\/v0\.0\.0\b[^'"`]*/g;
/** A key of the folder's texts (namespace `migration`) in a string. */
const MIGRATION_KEY = /['"`]migration\./;

/** The default and named bindings of an import clause (`A, { b as c, type D }` gives `A`, `c`, `D`). */
function bindings(clause: string): string[] {
    const open = clause.indexOf('{');
    const head = (open < 0 ? clause : clause.slice(0, open)).replace(/[,\s]+$/, '').trim();
    const named = open < 0 ? '' : clause.slice(open + 1, clause.indexOf('}'));
    const star = /^\*\s+as\s+(\w+)$/.exec(head);
    const names = [...(star ? [star[1]!] : head ? [head] : []), ...named.split(',')];
    return names.map((n) => n.trim().replace(/^type\s+/, '').split(/\s+as\s+/).pop()!).filter(Boolean);
}

const lineOf = (text: string, index: number) => text.slice(0, index).split('\n').length;

/** The imports in `text` (a file below `src/`) that resolve into the folder, with the names they bring in. */
export function folderImports(fromFile: string, text: string): { line: number; specifier: string; names: string[] }[] {
    return [...text.matchAll(IMPORT)].flatMap((m) => {
        const specifier = m[2] ?? m[3]!;
        const target = resolveImport(fromFile, specifier);
        if (target === null || !target.startsWith(FOLDER)) return [];
        return [{ line: lineOf(text, m.index + m[0].length - 1), specifier, names: m[2] === undefined ? [] : bindings(m[1] ?? '') }];
    });
}

/** The 1-based lines that use one of `names` as a whole word and carry no marker. */
export function unmarkedUses(text: string, names: readonly string[]): number[] {
    if (names.length === 0) return [];
    const word = new RegExp(`\\b(?:${names.map((n) => n.replace(/[$]/g, '\\$&')).join('|')})\\b`);
    return text.split('\n').flatMap((line, i) => (word.test(line) && !line.includes(MARKER) ? [i + 1] : []));
}

function files(dir: string): string[] {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return files(full);
        return /\.(ts|vue|js|mjs|json|css|html)$/.test(entry.name) ? [full] : [];
    });
}

const posix = (base: string, f: string) => path.relative(base, f).split(path.sep).join('/');
const read = (f: string) => fs.readFileSync(path.join(SRC, f), 'utf8');
/** Every file below `src/` outside the folder and this guard, as paths below `src/`. */
const srcFilesOutside = () => files(SRC).map((f) => posix(SRC, f)).filter((f) => !f.startsWith(FOLDER) && f !== THIS_FILE);

/** The files below `src/` (tests and dev code included) with an import from the folder. */
function importers(): string[] {
    return srcFilesOutside().filter((f) => folderImports(f, read(f)).length > 0).sort();
}

function unmarkedImports(): string[] {
    return srcFilesOutside().flatMap((f) => {
        const lines = read(f).split('\n');
        return folderImports(f, read(f)).filter((i) => !lines[i.line - 1]!.includes(MARKER)).map((i) => `${f}:${i.line}`);
    });
}

function danglingUses(): string[] {
    return HOOKS.flatMap((f) => {
        const text = read(f);
        const names = folderImports(f, text).flatMap((i) => i.names);
        return unmarkedUses(text, names).map((line) => `${f}:${line}`);
    });
}

function markedFilesOutside(): string[] {
    const inSrc = srcFilesOutside().filter((f) => !HOOKS.includes(f)).map((f) => `src/${f}`);
    const inE2e = files(path.join(EXTENSION, 'e2e')).map((f) => posix(EXTENSION, f));
    return [...inSrc, ...inE2e].filter((f) => !MARKED_ELSEWHERE.includes(f) && fs.readFileSync(path.join(EXTENSION, f), 'utf8').includes(MARKER));
}

function otherPathStrings(): string[] {
    return srcFilesOutside().flatMap((f) => {
        const text = read(f);
        const specifiers = new Set(HOOKS.includes(f) ? folderImports(f, text).map((i) => i.specifier) : []);
        return [...text.matchAll(FOLDER_PATH_STRING)]
            .filter((m) => !specifiers.has(m[0].slice(1)))
            .map((m) => `${f}:${lineOf(text, m.index)}`);
    });
}

/** The indexes of `texts` that name a key of the folder's texts; without `texts`, the files below `src/` outside the folder that do. */
export function migrationKeysOutside(texts: readonly string[]): number[];
export function migrationKeysOutside(): string[];
export function migrationKeysOutside(texts?: readonly string[]): (number | string)[] {
    if (texts !== undefined) return texts.flatMap((text, i) => (MIGRATION_KEY.test(text) ? [i] : []));
    return srcFilesOutside().filter((f) => MIGRATION_KEY.test(read(f)));
}

describe('migration hook checker (self-check)', () => {
    it('finds imports into the folder by alias and relative path, with their names', () => {
        expect(folderImports('App.vue', "import MigrationView from '@/migrations/v0.0.0/MigrationView.vue'; // migration v0.0.0 hook"))
            .toEqual([{ line: 1, specifier: '@/migrations/v0.0.0/MigrationView.vue', names: ['MigrationView'] }]);
        expect(folderImports('backup/outdated.ts', "import { V000_BACKUP as B, type X } from '../migrations/v0.0.0/backup';")[0]!.names).toEqual(['B', 'X']);
        expect(folderImports('a.ts', "await import('@/migrations/v0.0.0/x')")).toHaveLength(1);
        expect(folderImports('a.ts', "import x from '@/migrations/v0.1.0/x'")).toEqual([]);
    });
    it('reports a use of an imported name on an unmarked line', () => {
        const text = "import { V000_BACKUP } from '@/migrations/v0.0.0/backup'; // migration v0.0.0 hook\nconst a = V000_BACKUP;\nconst b = V000_BACKUPS;";
        expect(unmarkedUses(text, ['V000_BACKUP'])).toEqual([2]);
    });
    it('finds a key of the migration\'s texts, not a path into the folder', () => {
        expect(migrationKeysOutside(["t('migration.groups.x')", "'migrations/v0.0.0'"])).toEqual([0]);
    });
});

describe('migration hooks', () => {
    it('lists at most eight production hook files', () => expect(HOOKS.filter((f) => !f.startsWith('dev/')).length).toBeLessThanOrEqual(8));
    it('only the hook files import from the folder (tests and dev code included)', () => expect(importers()).toEqual([...HOOKS].sort()));
    it('every import from the folder sits on a marked line', () => expect(unmarkedImports()).toEqual([]));
    it('every hook file is marked', () => expect(HOOKS.filter((f) => !read(f).includes(MARKER))).toEqual([]));
    it('what a hook file imports from the folder is used only on marked lines', () => expect(danglingUses()).toEqual([]));
    it('the marker appears only in the hook files, the listed files outside src and the folder', () => expect(markedFilesOutside()).toEqual([]));
    it('no other path string points into the folder (vi.mock, import.meta.glob, new URL)', () => expect(otherPathStrings()).toEqual([]));
    it('no file outside the folder names a key of the migration\'s texts', () => expect(migrationKeysOutside()).toEqual([]));
});
