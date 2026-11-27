// @vitest-environment node
/**
 * The demo branch of `main.ts` (spec 13.6, security F4): the app's own Vite config builds it in only when
 * `import.meta.env.DEV` is true and the mode is not `real`. A production build must pass `check-dist` with the demo
 * data strings (`loadDemoStrings`: those of `src/dev/` and of every migration folder's `dev/`); a development build
 * must fail it (proving the markers reach a bundle that contains the demo), and so must a production build whose entry
 * starts the demo unconditionally: the build check, not a source line of `main.ts`, is the demo guard.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'vite';
import { afterEach, describe, expect, it } from 'vitest';
import { checkDist, loadDemoStrings } from './check-dist.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const SRC = path.join(ROOT, 'src');
const dirs: string[] = [];
const nodeEnv = process.env.NODE_ENV;

afterEach(() => {
    process.env.NODE_ENV = nodeEnv;
    delete process.env.CPS_ALLOW_NON_PRODUCTION_BUILD;
    while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

/**
 * Builds the app with its config; `NODE_ENV` decides `import.meta.env.DEV` (Vitest itself sets it to `test`).
 * Changing `process.env` is safe only because each test file runs in its own process (Vitest's default `forks` pool,
 * not changed in vitest.config.ts) and these tests run one after another; with `threads` or `isolate: false` it would
 * leak into other files. `afterEach` restores it.
 */
async function buildApp(mode: string, env: 'production' | 'development'): Promise<string[]> {
    return checkDist(await buildInto(mode, env, { allowNonProduction: true }), { demoStrings: await loadDemoStrings(SRC) });
}

/**
 * `allowNonProduction` sets `CPS_ALLOW_NON_PRODUCTION_BUILD=1`, the tests' only way past the production guard of
 * `vite.config.ts` (spec 13.7); `afterEach` removes it again.
 */
async function buildInto(mode: string, env: 'production' | 'development', { allowNonProduction = false } = {}): Promise<string> {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-build-'));
    dirs.push(outDir);
    process.env.NODE_ENV = env;
    if (allowNonProduction) process.env.CPS_ALLOW_NON_PRODUCTION_BUILD = '1';
    await build({ root: ROOT, configFile: path.join(ROOT, 'vite.config.ts'), mode, logLevel: 'silent', build: { outDir, emptyOutDir: true } });
    return outDir;
}

/**
 * Builds `entryCode` as the entry of a temporary `index.html`, with the app's config in a real production build
 * (mode `production`, `NODE_ENV` production, the guard variable unset); returns the out folder.
 */
async function buildEntry(entryCode: string): Promise<string> {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-entry-'));
    dirs.push(root);
    fs.writeFileSync(path.join(root, 'index.html'), '<!DOCTYPE html>\n<script type="module" src="./entry.ts"></script>\n');
    fs.writeFileSync(path.join(root, 'entry.ts'), entryCode + '\n');
    const outDir = path.join(root, 'dist');
    process.env.NODE_ENV = 'production';
    delete process.env.CPS_ALLOW_NON_PRODUCTION_BUILD;
    await build({ root, configFile: path.join(ROOT, 'vite.config.ts'), mode: 'production', logLevel: 'silent', build: { outDir, emptyOutDir: true } });
    return outDir;
}

/** The one JavaScript bundle of a build. */
function bundleOf(outDir: string): string {
    const assets = path.join(outDir, 'assets');
    const [js] = fs.readdirSync(assets).filter((f) => f.endsWith('.js'));
    return fs.readFileSync(path.join(assets, js!), 'utf8');
}

/**
 * The demo strings of each migration folder (`src/migrations/<version>/dev/demo-strings.ts`), read on their own rather
 * than through `loadDemoStrings`; empty once the migration folders are gone.
 */
async function migrationDemoStrings(): Promise<Record<string, string[]>> {
    const migrations = path.join(SRC, 'migrations');
    const files = (fs.existsSync(migrations) ? fs.readdirSync(migrations) : []).map((name) => path.join(migrations, name, 'dev', 'demo-strings.ts')).filter((f) => fs.existsSync(f));
    return Object.fromEntries(await Promise.all(files.map(async (f) => [path.relative(SRC, f), ((await import(f)) as { DEMO_STRINGS: string[] }).DEMO_STRINGS] as const)));
}

describe('the demo in builds', () => {
    it('a production build has no demo code and no demo data', async () => {
        expect(await buildApp('production', 'production')).toEqual([]);
    }, 60_000);

    it('a development build contains the demo (so the markers would be found)', async () => {
        const failures = await buildApp('development', 'development');
        expect(failures.some((f) => f.startsWith('demo code (__DEMO__)'))).toBe(true);
        expect(failures.some((f) => f.startsWith('demo data "Platzhalterberg"'))).toBe(true);
        // A migration's scenario (migrations/<version>/dev/): its strings come from its own folder, every one is found.
        for (const [file, strings] of Object.entries(await migrationDemoStrings())) {
            for (const s of strings) expect(failures.some((f) => f.startsWith(`demo data "${s}"`)), `${file}: ${s}`).toBe(true);
        }
    }, 60_000);

    it('real mode never contains the demo, also with DEV on', async () => {
        expect(await buildApp('real', 'development')).toEqual([]);
    }, 60_000);

    it('a production build that starts the demo unconditionally fails the build check', async () => {
        const out = await buildEntry(`import { startDemo } from ${JSON.stringify(path.join(SRC, 'dev', 'services'))}; startDemo('de');`);
        expect(checkDist(out, { demoStrings: await loadDemoStrings(SRC) }).some((f) => f.startsWith('demo code (__DEMO__)'))).toBe(true);
    }, 60_000);

    it('a production build keeps the backend login (main.ts passes backendLogin: true, minified !0)', async () => {
        const code = bundleOf(await buildInto('production', 'production'));
        expect(code).toMatch(/\{backendLogin:(!0|true)\}/);
        expect(code).not.toMatch(/\{backendLogin:(!1|false)\}/);
    }, 60_000);
});

describe('version.txt (the release workflow compares it with the tag)', () => {
    it('holds exactly the app version the bundle carries (__APP_VERSION__)', async () => {
        const outDir = await buildInto('production', 'production');
        const version = fs.readFileSync(path.join(outDir, 'version.txt'), 'utf8');
        const base = (JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { version: string }).version;
        expect(version).toMatch(new RegExp(`^${base.replaceAll('.', '\\.')}(\\+([0-9a-f]+(-dirty)?|unknown))?$`));
        const code = bundleOf(outDir);
        expect([`"${version}"`, `'${version}'`, `\`${version}\``].some((quoted) => code.includes(quoted))).toBe(true);
    }, 60_000);
});

describe('only production builds (spec 13.7, a release must never ship a development build)', () => {
    it.each([
        ['development', 'development'],
        ['real', 'development'],
        ['real', 'production'],
        ['staging', 'production'],
        ['production', 'development'],
    ] as const)('refuses a build in mode %s with NODE_ENV %s', async (mode, env) => {
        await expect(buildInto(mode, env)).rejects.toThrow(/only production builds/);
    }, 60_000);

    it('refuses a development build even when the guard variable has another value than 1', async () => {
        process.env.CPS_ALLOW_NON_PRODUCTION_BUILD = 'true';
        await expect(buildInto('development', 'development')).rejects.toThrow(/only production builds/);
    }, 60_000);

    it('builds in mode production with NODE_ENV production', async () => {
        expect(bundleOf(await buildInto('production', 'production'))).not.toBe('');
    }, 60_000);
});

describe('one bundle (spec 13.5, ChurchTools’ CSP)', () => {
    it('the app’s config inlines a dynamic import into the one bundle instead of splitting it off', async () => {
        const src = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-split-'));
        dirs.push(src);
        fs.writeFileSync(path.join(src, 'lazy.js'), 'export const lazy = "lazy-module-text";\n');
        fs.writeFileSync(path.join(src, 'main.js'), 'import("./lazy.js").then((m) => console.log(m.lazy));\n');
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-build-'));
        dirs.push(outDir);
        process.env.NODE_ENV = 'production';
        await build({
            root: ROOT,
            configFile: path.join(ROOT, 'vite.config.ts'),
            mode: 'production',
            logLevel: 'silent',
            build: { outDir, emptyOutDir: true, rolldownOptions: { input: path.join(src, 'main.js') } },
        });
        const js = fs.readdirSync(path.join(outDir, 'assets')).filter((f) => f.endsWith('.js'));
        expect(js).toHaveLength(1);
        expect(bundleOf(outDir)).toContain('lazy-module-text');
    }, 60_000);
});
