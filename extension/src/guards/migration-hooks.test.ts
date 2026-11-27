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

/** A scanned file: its path and its text. */
interface Entry {
    readonly file: string;
    readonly text: string;
}

/** Every file below `src/` outside the folder and this guard, with paths below `src/`. */
const srcEntries = (): Entry[] =>
    files(SRC)
        .map((f) => posix(SRC, f))
        .filter((f) => !f.startsWith(FOLDER) && f !== THIS_FILE)
        .map((file) => ({ file, text: read(file) }));
/** Every file below `e2e/`, with paths below `extension/`. */
const e2eEntries = (): Entry[] => files(path.join(EXTENSION, 'e2e')).map((f) => ({ file: posix(EXTENSION, f), text: fs.readFileSync(f, 'utf8') }));

/** The files below `src/` (tests and dev code included) with an import from the folder. */
function importers(): string[] {
    return srcEntries().filter((e) => folderImports(e.file, e.text).length > 0).map((e) => e.file).sort();
}

/** The imports from the folder in `entries` (paths below `src/`) that sit on an unmarked line, as `file:line`. */
function unmarkedImports(entries: readonly Entry[]): string[] {
    return entries.flatMap(({ file, text }) => {
        const lines = text.split('\n');
        return folderImports(file, text).filter((i) => !lines[i.line - 1]!.includes(MARKER)).map((i) => `${file}:${i.line}`);
    });
}

function danglingUses(): string[] {
    return HOOKS.flatMap((f) => {
        const text = read(f);
        const names = folderImports(f, text).flatMap((i) => i.names);
        return unmarkedUses(text, names).map((line) => `${f}:${line}`);
    });
}

/** The files of `entries` (paths below `extension/`) that carry the marker without being in `allowed`. */
function markedFilesOutside(entries: readonly Entry[], allowed: readonly string[]): string[] {
    return entries.filter((e) => !allowed.includes(e.file) && e.text.includes(MARKER)).map((e) => e.file);
}

/** The path strings into the folder in `entries` (paths below `src/`), except the folder imports of the `hooks` files. */
function otherPathStrings(entries: readonly Entry[], hooks: readonly string[]): string[] {
    return entries.flatMap(({ file, text }) => {
        const specifiers = new Set(hooks.includes(file) ? folderImports(file, text).map((i) => i.specifier) : []);
        return [...text.matchAll(FOLDER_PATH_STRING)]
            .filter((m) => !specifiers.has(m[0].slice(1)))
            .map((m) => `${file}:${lineOf(text, m.index)}`);
    });
}

/** The indexes of `texts` that name a key of the folder's texts; without `texts`, the files below `src/` outside the folder that do. */
export function migrationKeysOutside(texts: readonly string[]): number[];
export function migrationKeysOutside(): string[];
export function migrationKeysOutside(texts?: readonly string[]): (number | string)[] {
    if (texts !== undefined) return texts.flatMap((text, i) => (MIGRATION_KEY.test(text) ? [i] : []));
    return srcEntries().filter((e) => MIGRATION_KEY.test(e.text)).map((e) => e.file);
}

describe('migration hook checker (self-check)', () => {
    it('finds imports into the folder by alias and relative path, with their names', () => {
        expect(folderImports('App.vue', "import MigrationView from '@/migrations/v0.0.0/MigrationView.vue'; // migration v0.0.0 hook"))
            .toEqual([{ line: 1, specifier: '@/migrations/v0.0.0/MigrationView.vue', names: ['MigrationView'] }]);
        expect(folderImports('backup/outdated.ts', "import { V000_BACKUP as B, type X } from '../migrations/v0.0.0/backup';")[0]!.names).toEqual(['B', 'X']);
        expect(folderImports('a.ts', "await import('@/migrations/v0.0.0/x')")).toHaveLength(1);
        expect(folderImports('a.ts', "import x from '@/migrations/v0.1.0/x'")).toEqual([]);
    });
    it('reports an import from the folder on an unmarked line, also one without names (side effect only)', () => {
        const entries = [
            { file: 'a.ts', text: "import '@/migrations/v0.0.0/x';\nimport '@/migrations/v0.0.0/y'; // migration v0.0.0 hook" },
            { file: 'b.ts', text: "import { V000_BACKUP } from './migrations/v0.0.0/backup';\nimport x from '@/migrations/v0.1.0/x';" },
        ];
        expect(unmarkedImports(entries)).toEqual(['a.ts:1', 'b.ts:1']);
    });
    it('reports a use of an imported name on an unmarked line', () => {
        const text = "import { V000_BACKUP } from '@/migrations/v0.0.0/backup'; // migration v0.0.0 hook\nconst a = V000_BACKUP;\nconst b = V000_BACKUPS;";
        expect(unmarkedUses(text, ['V000_BACKUP'])).toEqual([2]);
    });
    it('finds a path string into the folder in a file that is no hook (vi.mock, import.meta.glob, new URL)', () => {
        const text = [
            "vi.mock('@/migrations/v0.0.0/x');",
            "const pages = import.meta.glob('../migrations/v0.0.0/*.ts');",
            "const url = new URL('./migrations/v0.0.0/a', import.meta.url);",
            "vi.mock('@/migrations/v0.1.0/x');",
        ].join('\n');
        expect(otherPathStrings([{ file: 'a.ts', text }], [])).toEqual(['a.ts:1', 'a.ts:2', 'a.ts:3']);
    });
    it('leaves a hook file\'s own import specifier alone, not another path string in it', () => {
        const text = "import { V000_BACKUP } from '@/migrations/v0.0.0/backup'; // migration v0.0.0 hook\nvi.mock('@/migrations/v0.0.0/x');";
        expect(otherPathStrings([{ file: 'a.ts', text }], ['a.ts'])).toEqual(['a.ts:2']);
        expect(otherPathStrings([{ file: 'a.ts', text }], [])).toEqual(['a.ts:1', 'a.ts:2']);
    });
    it('reports a marked line in a file that may not carry the marker', () => {
        const entries = [
            { file: 'src/a.ts', text: 'const a = 1; // migration v0.0.0 hook' },
            { file: 'src/b.ts', text: 'const b = 1;' },
            { file: 'e2e/c.ts', text: '<!-- migration v0.0.0 hook -->' },
        ];
        expect(markedFilesOutside(entries, [])).toEqual(['src/a.ts', 'e2e/c.ts']);
        expect(markedFilesOutside(entries, ['src/a.ts'])).toEqual(['e2e/c.ts']);
    });
    it('scans the real src and e2e folders (a wrong root fails, also with no hook files left)', () => {
        expect(srcEntries().map((e) => e.file)).toEqual(expect.arrayContaining(['main.ts', 'App.vue']));
        expect(e2eEntries().map((e) => e.file)).toContain('e2e/demo.ts');
    });
    it('finds a key of the migration\'s texts, not a path into the folder', () => {
        expect(migrationKeysOutside(["t('migration.groups.x')", "'migrations/v0.0.0'"])).toEqual([0]);
    });
});

describe('migration hooks', () => {
    it('lists at most eight production hook files', () => expect(HOOKS.filter((f) => !f.startsWith('dev/')).length).toBeLessThanOrEqual(8));
    it('only the hook files import from the folder (tests and dev code included)', () => expect(importers()).toEqual([...HOOKS].sort()));
    it('every import from the folder sits on a marked line', () => expect(unmarkedImports(srcEntries())).toEqual([]));
    it('every hook file is marked', () => expect(HOOKS.filter((f) => !read(f).includes(MARKER))).toEqual([]));
    it('what a hook file imports from the folder is used only on marked lines', () => expect(danglingUses()).toEqual([]));
    it('the marker appears only in the hook files, the listed files outside src and the folder', () => {
        const scanned = [...srcEntries().map((e) => ({ ...e, file: `src/${e.file}` })), ...e2eEntries()];
        expect(markedFilesOutside(scanned, [...HOOKS.map((f) => `src/${f}`), ...MARKED_ELSEWHERE])).toEqual([]);
    });
    it('no other path string points into the folder (vi.mock, import.meta.glob, new URL)', () => expect(otherPathStrings(srcEntries(), HOOKS)).toEqual([]));
    it('no file outside the folder names a key of the migration\'s texts', () => expect(migrationKeysOutside()).toEqual([]));
});
