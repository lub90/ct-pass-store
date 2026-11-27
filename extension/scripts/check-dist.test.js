// @vitest-environment node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkDist, loadDemoStrings, localSecrets } from './check-dist.js';

let dir;

/**
 * The demo strings of each migration folder (`src/migrations/<version>/dev/demo-strings.ts`), read on their own rather
 * than through `loadDemoStrings`; empty once the migration folders are gone.
 */
async function migrationDemoStrings() {
    const src = path.join(import.meta.dirname, '..', 'src');
    const migrations = path.join(src, 'migrations');
    const files = (fs.existsSync(migrations) ? fs.readdirSync(migrations) : []).map((name) => path.join(migrations, name, 'dev', 'demo-strings.ts')).filter((f) => fs.existsSync(f));
    return Object.fromEntries(await Promise.all(files.map(async (f) => [path.relative(src, f), (await import(f)).DEMO_STRINGS])));
}
const MIGRATION_DEMO_STRINGS = await migrationDemoStrings();

/** Builds a passing dist folder, then applies `mutate` to it. */
function makeDist(mutate = () => {}) {
    fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
    fs.writeFileSync(
        path.join(dir, 'index.html'),
        '<!doctype html><html><head><script type="module" src="/ccm/ctpassstore/assets/index-abc.js"></script></head><body></body></html>',
    );
    fs.writeFileSync(path.join(dir, 'assets', 'index-abc.js'), 'console.log("hello");');
    fs.writeFileSync(path.join(dir, 'assets', 'index-abc.css'), 'body{margin:0}');
    fs.writeFileSync(path.join(dir, 'THIRD-PARTY-LICENSES.txt'), 'vue 3.5.0\nMIT\n');
    mutate(dir);
    return dir;
}

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-dist-'));
});
afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
});

describe('checkDist', () => {
    it('passes for one bundle and no inline script', () => {
        expect(checkDist(makeDist())).toEqual([]);
    });

    it('fails for two JavaScript bundles', () => {
        const failures = checkDist(makeDist((d) => fs.writeFileSync(path.join(d, 'assets', 'chunk-1.js'), '1;')));
        expect(failures.join('\n')).toMatch(/exactly one JavaScript bundle/);
    });

    it('fails without any JavaScript bundle (exactly one, spec 13.5)', () => {
        const failures = checkDist(makeDist((d) => fs.rmSync(path.join(d, 'assets', 'index-abc.js'))));
        expect(failures.join('\n')).toMatch(/exactly one JavaScript bundle, found 0/);
    });

    it('counts an .mjs file as a second bundle', () => {
        const failures = checkDist(makeDist((d) => fs.writeFileSync(path.join(d, 'assets', 'chunk.mjs'), '1;')));
        expect(failures.join('\n')).toMatch(/exactly one JavaScript bundle/);
    });

    it('fails for an instance host inside a sourcemap', () => {
        const failures = checkDist(
            makeDist((d) => fs.writeFileSync(path.join(d, 'assets', 'index-abc.js.map'), '{"sourcesContent":["https://gemeinde.church.tools"]}')),
        );
        expect(failures.join('\n')).toMatch(/gemeinde\.church\.tools in assets\/index-abc\.js\.map|"gemeinde\.church\.tools" in assets/);
    });

    it('fails for an instance host inside the licence file', () => {
        const failures = checkDist(
            makeDist((d) => fs.appendFileSync(path.join(d, 'THIRD-PARTY-LICENSES.txt'), 'see https://gemeinde.church.tools')),
        );
        expect(failures.join('\n')).toMatch(/gemeinde\.church\.tools" in THIRD-PARTY-LICENSES\.txt/);
    });

    it('fails for an inline script without src', () => {
        const failures = checkDist(
            makeDist((d) => fs.writeFileSync(path.join(d, 'index.html'), '<html><script>alert(1)</script></html>')),
        );
        expect(failures.join('\n')).toMatch(/inline script/);
    });

    it('fails for an instance host', () => {
        const failures = checkDist(
            makeDist((d) => fs.writeFileSync(path.join(d, 'assets', 'index-abc.js'), 'fetch("https://gemeinde.church.tools/api")')),
        );
        expect(failures.join('\n')).toMatch(/gemeinde\.church\.tools/);
    });

    it('allows example.church.tools', () => {
        const failures = checkDist(
            makeDist((d) => fs.writeFileSync(path.join(d, 'assets', 'index-abc.js'), '"https://example.church.tools"')),
        );
        expect(failures).toEqual([]);
    });

    it('fails for an instance host in upper case (host names are case-insensitive)', () => {
        const failures = checkDist(
            makeDist((d) => fs.writeFileSync(path.join(d, 'assets', 'index-abc.js'), 'fetch("https://Gemeinde.CHURCH.Tools/api")')),
        );
        expect(failures).toEqual(['instance host "Gemeinde.CHURCH.Tools" in assets/index-abc.js']);
    });

    it('allows example.church.tools in upper case', () => {
        const failures = checkDist(
            makeDist((d) => fs.writeFileSync(path.join(d, 'assets', 'index-abc.js'), '"https://EXAMPLE.Church.Tools"')),
        );
        expect(failures).toEqual([]);
    });

    it('fails for a @font-face with an external URL', () => {
        const failures = checkDist(
            makeDist((d) =>
                fs.writeFileSync(
                    path.join(d, 'assets', 'index-abc.css'),
                    '@font-face{font-family:X;src:url(https://fonts.example.org/x.woff2)}',
                ),
            ),
        );
        expect(failures.join('\n')).toMatch(/external font/);
    });

    it('fails for the demo marker __DEMO__', () => {
        const failures = checkDist(
            makeDist((d) => fs.writeFileSync(path.join(d, 'assets', 'index-abc.js'), 'if(__DEMO__){}')),
        );
        expect(failures.join('\n')).toMatch(/demo/i);
    });

    it('fails for the demo marker inside a sourcemap or another text file', () => {
        const failures = checkDist(
            makeDist((d) => {
                fs.writeFileSync(path.join(d, 'assets', 'index-abc.js.map'), '{"sourcesContent":["const m = \\"__DEMO__\\""]}');
                fs.writeFileSync(path.join(d, 'assets', 'index-abc.css'), '/* __DEMO__ */');
            }),
        );
        expect(failures).toContain('demo code (__DEMO__) in assets/index-abc.js.map');
        expect(failures).toContain('demo code (__DEMO__) in assets/index-abc.css');
    });

    it('fails on the ct-utils fake marker', () => {
        const failures = checkDist(
            makeDist((d) => fs.writeFileSync(path.join(d, 'assets', 'index-abc.js'), 'const m="__CT_UTILS_FAKE__";')),
        );
        expect(failures).toEqual(['fake code (__CT_UTILS_FAKE__) in assets/index-abc.js']);
    });

    it('fails for a demo data string in any text file', () => {
        const failures = checkDist(
            makeDist((d) => {
                fs.writeFileSync(path.join(d, 'assets', 'index-abc.js'), 'const p = "Ada Beispielmann";');
                fs.appendFileSync(path.join(d, 'index.html'), '<!-- demo-oauth-client -->');
            }),
            { demoStrings: ['Ada Beispielmann', 'demo-oauth-client'] },
        );
        expect(failures).toContain('demo data "Ada Beispielmann" in assets/index-abc.js');
        expect(failures).toContain('demo data "demo-oauth-client" in index.html');
    });

    it('passes when no demo data string appears', () => {
        expect(checkDist(makeDist(), { demoStrings: ['Ada Beispielmann'] })).toEqual([]);
    });

    it('fails when THIRD-PARTY-LICENSES.txt is missing', () => {
        const failures = checkDist(makeDist((d) => fs.rmSync(path.join(d, 'THIRD-PARTY-LICENSES.txt'))));
        expect(failures.join('\n')).toMatch(/THIRD-PARTY-LICENSES\.txt/);
    });

    describe('values of local .env files (security MINOR 5 of Task 17)', () => {
        const token = { name: 'CT_LOGIN_TOKEN', file: '.env', value: 'dummy-local-token-value' };

        it('fails when the value of a local CT_* variable appears in any text file, without printing it', () => {
            const failures = checkDist(
                makeDist((d) => fs.writeFileSync(path.join(d, 'assets', 'index-abc.js.map'), `{"x":"Login ${token.value}"}`)),
                { secrets: [token] },
            );
            expect(failures).toEqual(['the value of CT_LOGIN_TOKEN (from .env) in assets/index-abc.js.map']);
            expect(failures.join('\n')).not.toContain(token.value);
        });

        it('passes when no value appears', () => {
            expect(checkDist(makeDist(), { secrets: [token] })).toEqual([]);
        });
    });

    describe('localSecrets', () => {
        let envDir;
        beforeEach(() => {
            envDir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-dist-env-'));
        });
        afterEach(() => {
            fs.rmSync(envDir, { recursive: true, force: true });
        });
        const env = (file, content) => fs.writeFileSync(path.join(envDir, file), content);

        it('reads the CT_* values of .env and every .env.* file', () => {
            env('.env', 'CT_BASE_URL=https://gemeinde.example.org\nCT_LOGIN_TOKEN="abc def 123 456"\n');
            env('.env.real', "# comment\nexport CT_PASSWORD='dummy-password-value'\nCT_API_TOKEN=api-token-value # note\r\n");
            expect(localSecrets(envDir)).toEqual([
                { name: 'CT_BASE_URL', file: '.env', value: 'https://gemeinde.example.org' },
                { name: 'CT_LOGIN_TOKEN', file: '.env', value: 'abc def 123 456' },
                { name: 'CT_PASSWORD', file: '.env.real', value: 'dummy-password-value' },
                { name: 'CT_API_TOKEN', file: '.env.real', value: 'api-token-value' },
            ]);
        });

        it('also reads the old VITE_PASSWORD and VITE_BASE_URL an unmigrated .env may still hold, not VITE_USERNAME', () => {
            env('.env', 'VITE_USERNAME=someone@example.org\nVITE_PASSWORD=old-password-1\nVITE_BASE_URL=https://x.example.org\n');
            expect(localSecrets(envDir).map((s) => s.name)).toEqual(['VITE_PASSWORD', 'VITE_BASE_URL']);
        });

        it('skips other variables, values shorter than 8 characters and .env-example', () => {
            // `CT_LOGIN_TOKEN=   ` must not take the next line as its value (Node's util.parseEnv does).
            env('.env', 'OTHER_TOKEN=long-enough-value\nCT_CONTRACT_RECORD=1\nCT_LOGIN_TOKEN=   \nCT_PATH=/api\n#CT_X=commented-out-value\n');
            env('.env-example', 'CT_LOGIN_TOKEN=example-value-long\n');
            expect(localSecrets(envDir)).toEqual([]);
        });

        it('keeps a value of exactly 8 characters, skips one of 7 (the boundary)', () => {
            env('.env', 'CT_EIGHT=12345678\nCT_SEVEN=1234567\n');
            expect(localSecrets(envDir)).toEqual([{ name: 'CT_EIGHT', file: '.env', value: '12345678' }]);
        });

        it('is empty without any .env file', () => {
            expect(localSecrets(envDir)).toEqual([]);
        });

        it('skips a folder named like an .env file', () => {
            fs.mkdirSync(path.join(envDir, '.env.d'));
            expect(localSecrets(envDir)).toEqual([]);
        });
    });

    describe('loadDemoStrings', () => {
        let src;
        beforeEach(() => {
            src = fs.mkdtempSync(path.join(os.tmpdir(), 'check-dist-src-'));
        });
        afterEach(() => {
            fs.rmSync(src, { recursive: true, force: true });
        });
        const put = (file, source) => {
            fs.mkdirSync(path.dirname(path.join(src, file)), { recursive: true });
            fs.writeFileSync(path.join(src, file), source);
        };
        const MIGRATION = 'migrations/v9.9.9/dev/demo-strings.ts';

        it('loads the demo strings of every migration folder', async () => {
            put('dev/demo-data.ts', "export const DEMO_STRINGS: string[] = ['Aaaaaaa1'];\n");
            put(MIGRATION, "export const DEMO_STRINGS: string[] = ['Bbbbbbb2'];\n");
            put('migrations/v9.9.9/other.ts', 'export const x = 1;\n');
            expect(await loadDemoStrings(src)).toEqual(['Aaaaaaa1', 'Bbbbbbb2']);
        });

        it('loads the core strings alone when no migration folder has dev code', async () => {
            put('dev/demo-data.ts', "export const DEMO_STRINGS = ['Aaaaaaa1'];\n");
            put('migrations/v9.9.9/backup.ts', 'export const x = 1;\n');
            expect(await loadDemoStrings(src)).toEqual(['Aaaaaaa1']);
        });

        it('fails closed on an empty migration list', async () => {
            put('dev/demo-data.ts', "export const DEMO_STRINGS = ['Aaaaaaa1'];\n");
            put(MIGRATION, 'export const DEMO_STRINGS = [];\n');
            await expect(loadDemoStrings(src)).rejects.toThrow(/migrations\/v9\.9\.9\/dev\/demo-strings\.ts/);
        });

        it.each([
            ['without DEMO_STRINGS', 'export const OTHER = ["Bbbbbbb2"];\n'],
            ['with a list holding an empty string', 'export const DEMO_STRINGS = ["Bbbbbbb2", ""];\n'],
            ['with a list holding a number', 'export const DEMO_STRINGS = ["Bbbbbbb2", 7];\n'],
            ['with a string instead of a list', 'export const DEMO_STRINGS = "Bbbbbbb2";\n'],
            ['that cannot be loaded', 'export const DEMO_STRINGS = [;\n'],
        ])('fails closed on a migration module %s, naming the file', async (_case, source) => {
            put('dev/demo-data.ts', "export const DEMO_STRINGS = ['Aaaaaaa1'];\n");
            put(MIGRATION, source);
            await expect(loadDemoStrings(src)).rejects.toThrow(/migrations\/v9\.9\.9\/dev\/demo-strings\.ts/);
        });

        it('keeps the import error as the cause when a module cannot be loaded', async () => {
            put('dev/demo-data.ts', "export const DEMO_STRINGS = ['Aaaaaaa1'];\n");
            put(MIGRATION, 'export const DEMO_STRINGS = [;\n');
            const error = await loadDemoStrings(src).catch((e) => e);
            expect(error.message).toMatch(/migrations\/v9\.9\.9\/dev\/demo-strings\.ts/);
            expect(error.cause).toBeInstanceOf(Error);
        });

        it('fails closed on a migration dev folder without demo-strings.ts, naming the missing file', async () => {
            put('dev/demo-data.ts', "export const DEMO_STRINGS = ['Aaaaaaa1'];\n");
            put('migrations/v9.9.9/dev/demo.ts', 'export const x = 1;\n');
            await expect(loadDemoStrings(src)).rejects.toThrow(/migrations\/v9\.9\.9\/dev\/demo-strings\.ts/);
        });

        it('fails closed on a missing or empty core list, naming the file', async () => {
            await expect(loadDemoStrings(src)).rejects.toThrow(/dev\/demo-data\.ts/);
            put('dev/demo-data.ts', 'export const DEMO_STRINGS = [];\n');
            await expect(loadDemoStrings(src)).rejects.toThrow(/dev\/demo-data\.ts/);
        });

        it('reads the real src folder: the core strings and every migration folder\'s', async () => {
            const strings = await loadDemoStrings(path.join(import.meta.dirname, '..', 'src'));
            expect(strings).toContain('Beispielmann');
            for (const [file, own] of Object.entries(MIGRATION_DEMO_STRINGS)) {
                for (const s of own) expect(strings, `${file}: ${s}`).toContain(s);
            }
        });
    });

    describe('as a command', () => {
        const run = (d, ...more) => spawnSync(process.execPath, [path.join(import.meta.dirname, 'check-dist.js'), d, ...more], { encoding: 'utf8' });
        const SRC = path.join(import.meta.dirname, '..', 'src');
        /** A stand-in src folder (test only), next to the dist folder: `files` maps paths below it to their source. */
        const stub = (files) => {
            const src = path.join(dir, '..', `${path.basename(dir)}-src`);
            for (const [file, source] of Object.entries(files)) {
                fs.mkdirSync(path.dirname(path.join(src, file)), { recursive: true });
                fs.writeFileSync(path.join(src, file), source);
            }
            stubs.push(src);
            return src;
        };
        const stubs = [];
        afterEach(() => {
            while (stubs.length) fs.rmSync(stubs.pop(), { recursive: true, force: true });
        });

        it('passes a clean build', () => {
            const result = run(makeDist());
            expect(result.stderr).toBe('');
            expect(result.status).toBe(0);
        });

        it('fails on the demo data strings of src/dev/demo-data.ts', () => {
            const result = run(makeDist((d) => fs.writeFileSync(path.join(d, 'assets', 'index-abc.js'), '"Ada Beispielmann"')));
            expect(result.status).toBe(1);
            expect(result.stderr).toContain('demo data "Beispielmann" in assets/index-abc.js');
        });

        for (const [file, own] of Object.entries(MIGRATION_DEMO_STRINGS)) {
            it(`a dist with a migration demo string fails (${file})`, () => {
                const result = run(makeDist((d) => fs.writeFileSync(path.join(d, 'assets', 'index-abc.js'), own.map((s) => `"Alter ${s}"`).join(';'))));
                expect(result.status).toBe(1);
                for (const s of own) expect(result.stderr).toContain(`demo data "${s}" in assets/index-abc.js`);
            });
        }

        it('fails closed when the demo data module has no strings', () => {
            const result = run(makeDist(), stub({ 'dev/demo-data.ts': 'export const DEMO_STRINGS = [];\n' }));
            expect(result.status).toBe(1);
            expect(result.stderr).toContain('no demo data strings');
            expect(result.stderr).toMatch(/dev\/demo-data\.ts/);
        });

        it('fails closed when DEMO_STRINGS is not a list', () => {
            const result = run(makeDist(), stub({ 'dev/demo-data.ts': 'export const DEMO_STRINGS = "Beispielmann";\n' }));
            expect(result.status).toBe(1);
            expect(result.stderr).toContain('no demo data strings');
        });

        it('fails closed when the demo data module is missing', () => {
            const result = run(makeDist(), path.join(dir, 'no-such-src'));
            expect(result.status).toBe(1);
            expect(result.stderr).toContain('demo data strings could not be loaded');
        });

        it('fails closed when a migration folder\'s list is empty, naming the file', () => {
            const src = stub({ 'dev/demo-data.ts': 'export const DEMO_STRINGS = ["Zyxwvutsrq"];\n', 'migrations/v9.9.9/dev/demo-strings.ts': 'export const DEMO_STRINGS = [];\n' });
            const result = run(makeDist(), src);
            expect(result.status).toBe(1);
            expect(result.stderr).toMatch(/migrations\/v9\.9\.9\/dev\/demo-strings\.ts/);
        });

        it('fails on a local .env value in the build, names the variable and never prints the value', () => {
            const envDir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-dist-env-'));
            try {
                fs.writeFileSync(path.join(envDir, '.env.real'), 'CT_LOGIN_TOKEN=dummy-local-token-value\n');
                const result = run(
                    makeDist((d) => fs.writeFileSync(path.join(d, 'assets', 'index-abc.js'), '"dummy-local-token-value"')),
                    SRC,
                    envDir,
                );
                expect(result.status).toBe(1);
                expect(result.stderr).toContain('the value of CT_LOGIN_TOKEN (from .env.real) in assets/index-abc.js');
                expect(result.stderr + result.stdout).not.toContain('dummy-local-token-value');
            } finally {
                fs.rmSync(envDir, { recursive: true, force: true });
            }
        });

        it('uses the strings of the given src folder, its migration folders included', () => {
            const src = stub({ 'dev/demo-data.ts': 'export const DEMO_STRINGS = ["Zyxwvutsrq"];\n', 'migrations/v9.9.9/dev/demo-strings.ts': 'export const DEMO_STRINGS = ["Qrstuvwxyz"];\n' });
            const result = run(makeDist((d) => fs.writeFileSync(path.join(d, 'assets', 'index-abc.js'), '"Zyxwvutsrq Qrstuvwxyz"')), src);
            expect(result.status).toBe(1);
            expect(result.stderr).toContain('demo data "Zyxwvutsrq"');
            expect(result.stderr).toContain('demo data "Qrstuvwxyz"');
        });
    });
});
