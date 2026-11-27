#!/usr/bin/env node
// Post-build guard (spec 13.5): rules a normal build would silently break.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function walk(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        return entry.isDirectory() ? walk(full) : [full];
    });
}

/** Shorter values are skipped: they would match by chance (flags like `CT_CONTRACT_RECORD=1`, paths like `/api`). */
const MIN_SECRET_LENGTH = 8;

/**
 * `KEY=value` lines of an env file, as dotenv reads them on one line: optional `export `, quotes removed, an unquoted
 * value ends at ` #`. (Node's `util.parseEnv` is not used: it takes the next line as the value of `KEY=   `.)
 */
function parseEnvLines(text) {
    const entries = [];
    for (const raw of text.split(/\r?\n/)) {
        const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/.exec(raw);
        if (!match) continue;
        const [, name, rest] = match;
        const quoted = /^(['"`])(.*)\1/.exec(rest);
        entries.push([name, quoted ? quoted[2] : rest.replace(/\s+#.*$/, '')]);
    }
    return entries;
}

/**
 * The values of local `.env` and `.env.*` files in `envDir` that must never reach a build: every `CT_*` variable and the
 * old `VITE_PASSWORD` and `VITE_BASE_URL` of an unmigrated `.env`. Not the old `VITE_USERNAME`: a user name may appear
 * in a build for good reasons (a person's name in a licence text). A local safety net only: CI has no `.env`. Returns
 * `{ name, file, value }`; callers must never print `value`.
 */
export function localSecrets(envDir) {
    const files = fs
        .readdirSync(envDir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && /^\.env(\..+)?$/.test(entry.name))
        .map((entry) => entry.name)
        .sort();
    return files.flatMap((file) =>
        parseEnvLines(fs.readFileSync(path.join(envDir, file), 'utf8'))
            .filter(([name]) => /^CT_/.test(name) || ['VITE_PASSWORD', 'VITE_BASE_URL'].includes(name))
            .map(([name, value]) => ({ name, file, value: value.trim() }))
            .filter(({ value }) => value.length >= MIN_SECRET_LENGTH),
    );
}

/**
 * Checks a build folder and returns the list of failures (empty when it passes). `demoStrings`: texts of the demo data
 * (`loadDemoStrings`) that must not appear anywhere in the build. `secrets`: values of local `.env` files
 * (`localSecrets`) that must not appear either; a failure names the variable, never the value.
 */
export function checkDist(dist, { demoStrings = [], secrets = [] } = {}) {
    const failures = [];
    const files = walk(dist);
    // Everything that is not a known binary type is scanned as text: sourcemaps, licence texts, JSON, SVG, ...
    const binary = /\.(png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|eot|zip|gz|br|pdf)$/i;
    const text = files.filter((f) => !binary.test(f));
    const rel = (f) => path.relative(dist, f);

    // 1. One bundle: a tab must never request a chunk an update has deleted.
    const scripts = files.filter((f) => /\.(js|mjs|cjs)$/.test(f));
    if (scripts.length !== 1) {
        failures.push(`expected exactly one JavaScript bundle, found ${scripts.length}: ${scripts.map(rel).join(', ')}`);
    }

    // 2. No inline script: the ChurchTools CSP has no 'unsafe-inline' in script-src.
    const indexHtml = path.join(dist, 'index.html');
    if (!fs.existsSync(indexHtml)) {
        failures.push('index.html missing');
    } else {
        for (const tag of fs.readFileSync(indexHtml, 'utf8').match(/<script\b[^>]*>/gi) ?? []) {
            if (!/\bsrc=/.test(tag)) failures.push(`inline script in index.html: ${tag}`);
        }
    }

    // 3. No instance host: the package is meant for other congregations too.
    for (const file of text) {
        const content = fs.readFileSync(file, 'utf8');
        for (const host of content.match(/[a-z0-9-]+\.church\.tools/gi) ?? []) {
            if (host.toLowerCase() !== 'example.church.tools') failures.push(`instance host "${host}" in ${rel(file)}`);
        }
        for (const key of ['CT_LOGIN_TOKEN', 'VITE_PASSWORD', 'VITE_USERNAME', 'VITE_BASE_URL']) {
            if (content.includes(key)) failures.push(`dev credential key "${key}" in ${rel(file)}`);
        }
        for (const { name, file: envFile, value } of secrets) {
            if (content.includes(value)) failures.push(`the value of ${name} (from ${envFile}) in ${rel(file)}`);
        }
    }

    // 4. Fonts only from the own bundle: a font service would learn of every device.
    const fontServices = /fonts\.(googleapis|gstatic)\.com|use\.typekit\.net|fonts\.bunny\.net/i;
    const remoteFontFace = /@font-face\s*{[^}]*url\(\s*['"]?(https?:)?\/\//i;
    for (const file of text) {
        const content = fs.readFileSync(file, 'utf8');
        const hit = content.match(fontServices)?.[0] ?? (remoteFontFace.test(content) && '@font-face with an external url');
        if (hit) failures.push(`external font source "${hit}" in ${rel(file)}`);
    }

    // 5. No demo code or data: every dev module (below src/dev/ and a migration folder's dev/) carries the marker, the
    // ct-utils fake its own; they exist for development only.
    for (const file of text) {
        const content = fs.readFileSync(file, 'utf8');
        if (content.includes('__DEMO__')) failures.push(`demo code (__DEMO__) in ${rel(file)}`);
        // ct-utils tags its fake ChurchTools (`ct-utils/fake`, used by src/dev/) with its own marker.
        if (content.includes('__CT_UTILS_FAKE__')) failures.push(`fake code (__CT_UTILS_FAKE__) in ${rel(file)}`);
        for (const demo of demoStrings) {
            if (content.includes(demo)) failures.push(`demo data "${demo}" in ${rel(file)}`);
        }
    }

    // 6. Licence texts of the bundled packages travel with the build.
    if (!fs.existsSync(path.join(dist, 'THIRD-PARTY-LICENSES.txt'))) failures.push('THIRD-PARTY-LICENSES.txt missing');

    return failures;
}

/**
 * The demo data strings a build must not contain: `DEMO_STRINGS` of `<srcDir>/dev/demo-data.ts` and of every
 * `<srcDir>/migrations/<version>/dev/demo-strings.ts` (a migration's demo scenario lives in its folder). Fails closed:
 * each list must be a non-empty list of non-empty strings, and a migration folder with a `dev/` folder must have its
 * `dev/demo-strings.ts`; otherwise it throws, naming the file, since without the strings the check would pass silently.
 */
export async function loadDemoStrings(srcDir) {
    const name = (file) => path.join(path.basename(srcDir), path.relative(srcDir, file)).split(path.sep).join('/');
    const migrations = path.join(srcDir, 'migrations');
    const migrationDevFolders = fs.existsSync(migrations)
        ? fs
              .readdirSync(migrations, { withFileTypes: true })
              .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(migrations, entry.name, 'dev')))
              .map((entry) => path.join(migrations, entry.name, 'dev'))
              .sort()
        : [];
    const modules = [path.join(srcDir, 'dev', 'demo-data.ts'), ...migrationDevFolders.map((dev) => path.join(dev, 'demo-strings.ts'))];
    const strings = [];
    for (const file of modules) {
        let list;
        try {
            if (!fs.statSync(file).isFile()) throw new Error('not a file');
            ({ DEMO_STRINGS: list } = await import(/* @vite-ignore */ pathToFileURL(file).href));
        } catch (cause) {
            throw new Error(`the demo data strings could not be loaded from ${name(file)}`, { cause });
        }
        if (!Array.isArray(list) || list.length === 0 || !list.every((s) => typeof s === 'string' && s !== '')) {
            throw new Error(`no demo data strings in ${name(file)} (DEMO_STRINGS must be a non-empty list of non-empty strings)`);
        }
        strings.push(...list);
    }
    return strings;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    // `node scripts/check-dist.js [dist] [src folder] [.env folder]`; the last two exist for the tests.
    const dist = path.resolve(process.argv[2] ?? path.join(import.meta.dirname, '..', 'dist'));
    const srcDir = path.resolve(process.argv[3] ?? path.join(import.meta.dirname, '..', 'src'));
    let demoStrings;
    try {
        demoStrings = await loadDemoStrings(srcDir);
    } catch (error) {
        console.error(`dist check failed: ${error instanceof Error ? error.message : String(error)}`);
        process.exit(1);
    }
    const envDir = path.resolve(process.argv[4] ?? path.join(import.meta.dirname, '..'));
    const failures = checkDist(dist, { demoStrings, secrets: localSecrets(envDir) });
    if (failures.length) {
        console.error('dist check failed:\n  - ' + failures.join('\n  - '));
        process.exit(1);
    }
    console.log('dist check passed (one bundle, no inline script, no instance host, no local .env value, no external fonts, no demo or fake code, no demo data, licenses present)');
}
