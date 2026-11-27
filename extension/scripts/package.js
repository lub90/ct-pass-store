#!/usr/bin/env node
// Builds the upload ZIP from dist/: `npm run deploy` for developers, the release workflow for releases
// (.github/workflows/extension-release.yml). Same name and content in both: no sourcemaps, no .DS_Store.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Zips `<root>/dist/` into `<root>/releases/ctpassstore-extension-<version>.zip` (version from `<root>/package.json`),
 * replacing an existing ZIP of that version, and returns the ZIP's path. Throws when `dist/` is missing.
 *
 * @param {string} root the extension folder
 * @returns {string}
 */
export function packageExtension(root) {
    const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    if (!fs.existsSync(path.join(root, 'dist'))) {
        throw new Error('dist/ not found: run npm run build first');
    }
    const releases = path.join(root, 'releases');
    const zip = path.join(releases, `ctpassstore-extension-${version}.zip`);
    fs.mkdirSync(releases, { recursive: true });
    // zip adds to an existing archive: files deleted from dist/ would stay in it.
    fs.rmSync(zip, { force: true });
    execFileSync('zip', ['-r', '-q', zip, 'dist/', '-x', '*.map', '*.DS_Store'], { cwd: root, stdio: 'inherit' });
    return zip;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const root = path.resolve(process.argv[2] ?? path.join(import.meta.dirname, '..'));
    try {
        console.log(path.relative(root, packageExtension(root)));
    } catch (error) {
        console.error(error.message);
        process.exit(1);
    }
}
