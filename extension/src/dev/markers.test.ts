// @vitest-environment node
/**
 * Every dev module (below `src/dev/` and below a migration folder's `dev/`) carries the demo marker in
 * its code (not in a comment), so that `check-dist` notices any of them in a production build. Each module is bundled
 * and minified on its own, with only its main export used, and the marker must survive. A migration's
 * `dev/demo-strings.ts` is plain data without imports: its strings are what `check-dist` looks for, so they must
 * survive instead.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, type Rolldown } from 'vite';
import { describe, expect, it } from 'vitest';

const DEV = import.meta.dirname;
const SRC = path.resolve(DEV, '..');
const MIGRATIONS = path.join(SRC, 'migrations');

/** The main export of each module below src/dev/ (paths below `src/`): what a leaked import would pull into a bundle. */
const CORE_MAIN_EXPORT: Record<string, string> = {
    'dev/marker.ts': 'tagDemo',
    'dev/demo-data.ts': 'DEMO_SEED',
    'dev/fake-backend.ts': 'createFakeBackend',
    'dev/fake-own-data.ts': 'withOwnDataLevel',
    'dev/services.ts': 'createDemoServices',
};

/**
 * The dev modules a migration folder may have, with their main export: `dev/demo.ts` exports its demo scenario
 * (`V000_DEMO` for `v0.0.0`), `dev/demo-strings.ts` the strings `check-dist` looks for.
 */
function migrationMainExports(): Record<string, string> {
    const folders = fs.existsSync(MIGRATIONS) ? fs.readdirSync(MIGRATIONS, { withFileTypes: true }).filter((e) => e.isDirectory()) : [];
    return Object.fromEntries(
        folders.flatMap(({ name }) => [
            [`migrations/${name}/dev/demo.ts`, `V${name.replace(/\D/g, '')}_DEMO`],
            [`migrations/${name}/dev/demo-strings.ts`, 'DEMO_STRINGS'],
        ]).filter(([file]) => fs.existsSync(path.join(SRC, file!))),
    );
}

const MAIN_EXPORT: Record<string, string> = { ...CORE_MAIN_EXPORT, ...migrationMainExports() };

/** Bundles `export default <name>` of the module (an absolute path), minified, and returns the code. */
async function bundle(module: string, name: string): Promise<string> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-marker-'));
    try {
        const entry = path.join(dir, 'entry.ts');
        fs.writeFileSync(entry, `import { ${name} } from ${JSON.stringify(module)};\nexport default ${name};\n`);
        const result = await build({
            configFile: false,
            logLevel: 'silent',
            define: { __APP_VERSION__: '"test"' },
            resolve: { alias: { '@': SRC } },
            build: {
                write: false,
                minify: true,
                // Not lib mode: an app build, which drops comments, so only code can carry the marker.
                rollupOptions: {
                    input: entry,
                    preserveEntrySignatures: 'exports-only',
                    external: (id) => /^(vue|vue-router|vue-i18n|valibot|@churchtools|@mdi)(\/|$)/.test(id),
                },
            },
        });
        const outputs = (Array.isArray(result) ? result : [result]) as Rolldown.RolldownOutput[];
        return outputs
            .flatMap((o) => o.output)
            .map((chunk) => (chunk.type === 'chunk' ? chunk.code : ''))
            .join('\n');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

describe('demo markers in the dev code', () => {
    /** Every file below `dir` (any depth, any kind), as paths below `src/`. */
    const walk = (dir: string): string[] =>
        fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.relative(SRC, path.join(dir, e.name)).split(path.sep).join('/')]));
    const devFolders = [
        DEV,
        ...(fs.existsSync(MIGRATIONS) ? fs.readdirSync(MIGRATIONS).map((name) => path.join(MIGRATIONS, name, 'dev')) : []).filter((d) => fs.existsSync(d) && fs.statSync(d).isDirectory()),
    ];
    const modules = devFolders.flatMap(walk).filter((f) => !/\.test\.[jt]s$/.test(f));

    it('knows every dev module, those of the migration folders included', () => {
        expect(modules.sort()).toEqual(Object.keys(MAIN_EXPORT).sort());
        // Every module below a migration folder's dev/, found by walking all of src/ (none once the folders are gone).
        const inMigrations = walk(SRC).filter((f) => /^migrations\/[^/]+\/dev\//.test(f) && !/\.test\.[jt]s$/.test(f));
        expect(modules.filter((f) => f.startsWith('migrations/'))).toEqual(inMigrations.sort());
    });

    for (const [file, name] of Object.entries(MAIN_EXPORT)) {
        if (file.endsWith('/demo-strings.ts')) {
            it(`${file}: every string survives a minified build of ${name}`, async () => {
                const { DEMO_STRINGS } = (await import(/* @vite-ignore */ path.join(SRC, file))) as { DEMO_STRINGS: string[] };
                const code = await bundle(path.join(SRC, file), name);
                expect(DEMO_STRINGS.length).toBeGreaterThan(0);
                for (const s of DEMO_STRINGS) expect(code, s).toContain(s);
            }, 30_000);
        } else {
            it(`${file}: the marker survives a minified build of ${name}`, async () => {
                const code = await bundle(path.join(SRC, file), name);
                expect(code).toContain('__DEMO__');
            }, 30_000);
        }
    }

    // The fake ChurchTools of the demo comes from ct-utils, with ct-utils' own marker (check-dist looks for both).
    it('ct-utils/fake: its marker survives a minified build of createFakeChurchTools', async () => {
        const code = await bundle(fileURLToPath(import.meta.resolve('ct-utils/fake')), 'createFakeChurchTools');
        expect(code).toContain('__CT_UTILS_FAKE__');
    }, 30_000);
});
