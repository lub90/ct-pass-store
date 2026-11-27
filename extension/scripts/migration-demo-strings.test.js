// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrationDemoStrings } from './migration-demo-strings.js';

describe('migrationDemoStrings', () => {
    let src;
    beforeEach(() => {
        src = fs.mkdtempSync(path.join(os.tmpdir(), 'migration-demo-strings-'));
    });
    afterEach(() => {
        fs.rmSync(src, { recursive: true, force: true });
    });
    const put = (file, source) => {
        fs.mkdirSync(path.dirname(path.join(src, file)), { recursive: true });
        fs.writeFileSync(path.join(src, file), source);
    };

    it('is empty without migration folders, and for a migration folder without dev code', async () => {
        expect(await migrationDemoStrings(src)).toEqual({});
        put('migrations/v9.9.9/backup.ts', 'export const x = 1;\n');
        expect(await migrationDemoStrings(src)).toEqual({});
    });

    it('reads the strings of each migration folder with dev code, by file', async () => {
        put('migrations/v9.9.8/dev/demo-strings.ts', "export const DEMO_STRINGS = ['Aaaaaaa1'];\n");
        put('migrations/v9.9.9/dev/demo-strings.ts', "export const DEMO_STRINGS = ['Bbbbbbb2', 'Ccccccc3'];\n");
        expect(await migrationDemoStrings(src)).toEqual({
            'migrations/v9.9.8/dev/demo-strings.ts': ['Aaaaaaa1'],
            'migrations/v9.9.9/dev/demo-strings.ts': ['Bbbbbbb2', 'Ccccccc3'],
        });
    });

    it.each([
        ['without demo-strings.ts', 'migrations/v9.9.9/dev/demo.ts', 'export const x = 1;\n'],
        ['with an empty list', 'migrations/v9.9.9/dev/demo-strings.ts', 'export const DEMO_STRINGS = [];\n'],
        ['without DEMO_STRINGS', 'migrations/v9.9.9/dev/demo-strings.ts', "export const OTHER = ['Bbbbbbb2'];\n"],
    ])('fails on a dev folder %s, naming the file, so a loop over the result never passes on nothing', async (_case, file, source) => {
        put(file, source);
        await expect(migrationDemoStrings(src)).rejects.toThrow(/migrations\/v9\.9\.9\/dev\/demo-strings\.ts/);
    });

    it('finds the real migration folders\' strings while one has dev code', async () => {
        const real = path.join(import.meta.dirname, '..', 'src');
        const migrations = path.join(real, 'migrations');
        const withDev = fs.existsSync(migrations) ? fs.readdirSync(migrations).filter((v) => fs.existsSync(path.join(migrations, v, 'dev'))) : [];
        expect(Object.keys(await migrationDemoStrings(real)).sort()).toEqual(withDev.map((v) => `migrations/${v}/dev/demo-strings.ts`).sort());
    });
});
