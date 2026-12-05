/**
 * The demo stays in development (extension spec 13.6; threat model „Extension: build/dev boundary and secrets in the
 * dev setup“): production code reaches `src/dev/` only through the demo services imported by `main.ts` (whether a
 * build keeps them is `scripts/build.test.ts`'s check), never imports a migration folder's dev code, never uses
 * `localStorage`, and never turns on local http for the backend client. Dev code is every file below a `dev/` folder:
 * `src/dev/` and `src/migrations/<version>/dev/`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createServices } from '@/app/services';
import { BackendConfigError } from '@/backend/problems';
import { resolveImport } from './import-paths';

const SRC = path.resolve(import.meta.dirname, '..');
/** The mounted tests' harnesses: test code outside `*.test.ts`. */
const HARNESSES = [path.join(SRC, 'app-harness.ts'), path.join(SRC, 'views', 'settings', 'settings-harness.ts'), path.join(SRC, 'views', 'settings', 'storage-spy.ts'), path.join(SRC, 'backup', 'backup-harness.ts'), path.join(SRC, 'guards', 'ct-server.ts')];

function files(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return files(full);
        return /\.(ts|vue)$/.test(entry.name) ? [full] : [];
    });
}

/** Dev code (`path` below `src/`, posix): every file below `src/dev/` or below a migration folder's `dev/`. */
export function isDevFile(file: string): boolean {
    return /^(dev|migrations\/[^/]+\/dev)\//.test(file);
}

/** Whether `specifier`, imported by `fromFile` (below `src/`, posix), points into a migration folder's `dev/`. */
function importsMigrationDev(fromFile: string, specifier: string): boolean {
    const target = resolveImport(fromFile, specifier);
    return target !== null && /^migrations\/[^/]+\/dev(\/|$)/.test(target);
}

const rel = (f: string) => path.relative(SRC, f);
const posix = (f: string) => rel(f).split(path.sep).join('/');
/** Modules that can end up in a build: not tests, not dev code, not the test harnesses. */
const production = files(SRC).filter((f) => !f.endsWith('.test.ts') && !isDevFile(posix(f)) && !HARNESSES.includes(f));
/** `from '…'`, bare `import '…'` and `import('…')`. */
const imports = (f: string) =>
    [...fs.readFileSync(f, 'utf8').matchAll(/\bfrom\s+['"]([^'"]+)['"]|\bimport\s*\(?\s*['"]([^'"]+)['"]/g)].map((m) => m[1] ?? m[2]!);

describe('dev boundary', () => {
    it('finds production modules (self-check)', () => {
        expect(production.map(rel)).toContain('main.ts');
        expect(production.map(rel)).toContain(path.join('backend', 'api.ts'));
    });

    it('tells dev code by its dev/ folder (self-check)', () => {
        expect(isDevFile('dev/services.ts')).toBe(true);
        expect(isDevFile('migrations/v0.0.0/dev/demo.ts')).toBe(true);
        expect(isDevFile('migrations/v9.9.9/dev/sub/x.ts')).toBe(true);
        expect(isDevFile('migrations/v0.0.0/MigrationView.vue')).toBe(false);
        expect(isDevFile('migrations/v0.0.0/devices.ts')).toBe(false);
        expect(isDevFile('main.ts')).toBe(false);
        // Every module of a migration folder outside its dev/ counts as production (none once the folders are gone).
        const migrations = path.join(SRC, 'migrations');
        const migrationCode = (fs.existsSync(migrations) ? fs.readdirSync(migrations, { recursive: true, encoding: 'utf8' }) : [])
            .map((f) => `migrations/${f.split(path.sep).join('/')}`)
            .filter((f) => /\.(ts|vue)$/.test(f) && !f.endsWith('.test.ts') && !isDevFile(f));
        expect(production.map(posix).filter((f) => f.startsWith('migrations/')).sort()).toEqual(migrationCode.sort());
        expect(production.map(posix).filter((f) => /(^|\/)dev\//.test(f))).toEqual([]);
    });

    it('only main.ts imports from dev/, and only the demo services', () => {
        const found = production.flatMap((f) => imports(f).filter((i) => /(^|\/)dev\//.test(i)).map((i) => `${rel(f)} -> ${i}`));
        expect(found).toEqual(['main.ts -> ./dev/services']);
    });

    it('production code never imports a migration folder\'s dev code', () => {
        const found = production.flatMap((f) => imports(f).filter((i) => importsMigrationDev(posix(f), i)).map((i) => `${posix(f)} -> ${i}`));
        expect(found).toEqual([]);
    });

    it('the migration dev import check finds every spelling (self-check)', () => {
        for (const [from, spec] of [
            ['migrations/v0.0.0/MigrationView.vue', './dev/demo'],
            ['migrations/v0.0.0/MigrationView.vue', './dev'],
            ['migrations/v0.0.0/pages/A.vue', '../dev/demo-strings'],
            ['App.vue', '@/migrations/v9.9.9/dev/demo'],
            ['backup/outdated.ts', '../migrations/v9.9.9/dev/x'],
        ]) {
            expect(importsMigrationDev(from!, spec!), `${from} -> ${spec}`).toBe(true);
        }
        expect(importsMigrationDev('migrations/v0.0.0/MigrationView.vue', './devices')).toBe(false);
        expect(importsMigrationDev('migrations/v0.0.0/MigrationView.vue', './backup')).toBe(false);
    });

    it('no production code points at dev/ any other way (import.meta.glob, new URL, a path string)', () => {
        const pathToDev = /['"`](?:\.{1,2}\/|@\/|\/src\/)(?:[^'"`\n]*\/)?dev(?:\/[^'"`\n]*)?['"`]/g;
        const found = production.flatMap((f) => (fs.readFileSync(f, 'utf8').match(pathToDev) ?? []).map((m) => `${rel(f)}: ${m}`));
        expect(found).toEqual(['main.ts: \'./dev/services\'']);
    });

    it('the path pattern finds the other ways (self-check)', () => {
        const pathToDev = /['"`](?:\.{1,2}\/|@\/|\/src\/)(?:[^'"`\n]*\/)?dev(?:\/[^'"`\n]*)?['"`]/g;
        const samples = ["import.meta.glob('./dev/*.ts')", "new URL('../dev/demo-data.ts', import.meta.url)", 'const p = `@/dev/fake-backend`', "'../../dev'"];
        for (const sample of samples) expect(sample.match(pathToDev), sample).not.toBeNull();
        expect("'./devices/x'".match(pathToDev)).toBeNull();
        expect("'https://x.dev/a'".match(pathToDev)).toBeNull();
    });

    it('the test harnesses are imported by tests only', () => {
        expect(HARNESSES.every((f) => fs.existsSync(f))).toBe(true);
        const harnessImport = new RegExp(HARNESSES.map((f) => path.basename(f, '.ts').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'));
        const found = production.filter((f) => imports(f).some((i) => harnessImport.test(i))).map(rel);
        expect(found).toEqual([]);
    });

    // The fake ChurchTools moved from src/dev/ to ct-utils: its entries `ct-utils/fake` (the demo's) and
    // `ct-utils/testing` (the tests') are dev and test code, like dev/ itself. The app's contract cases import the
    // testing entry and are imported by tests only.
    const CONTRACT_CASES = path.join(SRC, 'setup', 'ct-contract-cases.ts');

    it('no production code imports the ct-utils fake or testing entry', () => {
        const found = production
            .filter((f) => f !== CONTRACT_CASES)
            .flatMap((f) => imports(f).filter((i) => /^ct-utils\/(fake|testing)(\/|$)/.test(i)).map((i) => `${rel(f)} -> ${i}`));
        expect(found).toEqual([]);
    });

    it('the app contract cases are imported by tests only', () => {
        expect(fs.existsSync(CONTRACT_CASES)).toBe(true);
        const found = production.filter((f) => imports(f).some((i) => i.includes('ct-contract-cases'))).map(rel);
        expect(found).toEqual([]);
    });

    it('production code never uses localStorage (the demo keeps its state there)', () => {
        const found = production.filter((f) => fs.readFileSync(f, 'utf8').includes('localStorage')).map(rel);
        expect(found).toEqual([]);
    });

    it('no production code has a local-http switch for the backend client', () => {
        const found = production.filter((f) => /allowLocalHttp|localhost|127\.0\.0\.1/.test(fs.readFileSync(f, 'utf8'))).map(rel);
        expect(found).toEqual([]);
    });

    it('the real services refuse a local http backend', () => {
        const services = createServices('de');
        for (const url of ['http://localhost:8080', 'http://127.0.0.1', 'http://localhost']) {
            expect(() => services.backend(url), url).toThrow(BackendConfigError);
        }
        expect(() => services.backend('https://pw.example')).not.toThrow();
    });
});

/**
 * One ChurchTools client (threat model „Extension: ChurchTools layer and KV store“, rejected-request errors): ct-utils scrubs
 * the error of a rejected request, but the client's logging and `onUnauthenticated` see it before the scrub. So production
 * code builds the client only in `app/services.ts` and never touches axios, the churchtools-client or those two hooks.
 */
describe('one ChurchTools client', () => {
    const code = (f: string) => fs.readFileSync(f, 'utf8');
    const CLIENT_FILES = ['app/services.ts'];
    const BANNED_IMPORT = /^(axios|@churchtools\/churchtools-client)(\/|$)/;
    const BANNED_CALL = /\b(activateLogging|onUnauthenticated)\s*\(/;
    const CREATE = /\bcreateClient\s*\(/;
    const violations = (name: string, text: string, specifiers: string[]): string[] => [
        ...specifiers.filter((i) => BANNED_IMPORT.test(i)).map((i) => `${name} imports ${i}`),
        ...(BANNED_CALL.test(text) ? [`${name} uses activateLogging/onUnauthenticated`] : []),
        ...(CREATE.test(text) && !CLIENT_FILES.includes(name) ? [`${name} creates a client`] : []),
    ];

    it('finds the violations (self-check)', () => {
        expect(violations('x.ts', "import axios from 'axios';", ['axios'])).toEqual(['x.ts imports axios']);
        expect(violations('x.ts', '', ['@churchtools/churchtools-client'])).toHaveLength(1);
        expect(violations('x.ts', 'client.activateLogging(true)', [])).toHaveLength(1);
        expect(violations('x.ts', 'onUnauthenticated (() => 1)', [])).toHaveLength(1);
        expect(violations('x.ts', 'createClient({})', [])).toEqual(['x.ts creates a client']);
        expect(violations('app/services.ts', 'createClient({})', [])).toEqual([]);
    });

    it('builds the only client in app/services.ts', () => {
        expect(CLIENT_FILES.every((f) => CREATE.test(code(path.join(SRC, f))))).toBe(true);
    });

    it('production code builds no other client and turns on neither logging nor onUnauthenticated', () => {
        const found = production.flatMap((f) => violations(posix(f), code(f), imports(f)));
        expect(found).toEqual([]);
    });
});
