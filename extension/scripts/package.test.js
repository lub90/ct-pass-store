// @vitest-environment node
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { packageExtension } from './package.js';

let root;

/** The entry names of a ZIP. */
function list(zip) {
    return execFileSync('unzip', ['-Z1', zip], { encoding: 'utf8' }).split('\n').filter(Boolean);
}

/** Writes `content` to `rel` under `root`, creating its folders. */
function write(rel, content) {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
}

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'package-'));
    write('package.json', JSON.stringify({ version: '1.2.3' }));
    write('dist/index.html', '<!doctype html>');
    write('dist/assets/a.js', 'console.log(1);');
    write('dist/assets/a.js.map', '{}');
    write('dist/.DS_Store', '');
});
afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
});

describe('packageExtension', () => {
    it('zips dist/ without maps into releases/ctpassstore-extension-<version>.zip', () => {
        const zip = packageExtension(root);
        expect(path.relative(root, zip)).toBe(path.join('releases', 'ctpassstore-extension-1.2.3.zip'));
        expect(list(zip).sort()).toEqual(['dist/', 'dist/assets/', 'dist/assets/a.js', 'dist/index.html']);
    });

    it('replaces an older ZIP of the same version instead of adding to it', () => {
        packageExtension(root);
        fs.rmSync(path.join(root, 'dist/assets/a.js'));
        packageExtension(root);
        expect(list(path.join(root, 'releases/ctpassstore-extension-1.2.3.zip'))).not.toContain('dist/assets/a.js');
    });

    it('refuses without dist/ and writes nothing', () => {
        fs.rmSync(path.join(root, 'dist'), { recursive: true });
        expect(() => packageExtension(root)).toThrow('dist/ not found: run npm run build first');
        expect(fs.existsSync(path.join(root, 'releases'))).toBe(false);
    });
});

describe('node scripts/package.js [root]', () => {
    const script = path.join(import.meta.dirname, 'package.js');

    it('prints the ZIP path relative to root', () => {
        const run = spawnSync(process.execPath, [script, root], { encoding: 'utf8' });
        expect(run.status).toBe(0);
        expect(run.stdout).toBe(`${path.join('releases', 'ctpassstore-extension-1.2.3.zip')}\n`);
        expect(run.stderr).toBe('');
    });

    it('exits 1 with the error message when dist/ is missing', () => {
        fs.rmSync(path.join(root, 'dist'), { recursive: true });
        const run = spawnSync(process.execPath, [script, root], { encoding: 'utf8' });
        expect(run.status).toBe(1);
        expect(run.stderr).toBe('dist/ not found: run npm run build first\n');
        expect(run.stdout).toBe('');
    });
});
