import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * The demo strings of each migration folder with dev code (`<srcDir>/migrations/<version>/dev/demo-strings.ts`), by
 * file below `srcDir`; for the tests of the build check, which read them on their own rather than through
 * `loadDemoStrings`. Empty once the migration folders are gone. A `dev/` folder without a non-empty `DEMO_STRINGS` list
 * fails, so a test that loops over the result can't pass while finding nothing.
 */
export async function migrationDemoStrings(srcDir) {
    const migrations = path.join(srcDir, 'migrations');
    const versions = fs.existsSync(migrations)
        ? fs
              .readdirSync(migrations, { withFileTypes: true })
              .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(migrations, entry.name, 'dev')))
              .map((entry) => entry.name)
              .sort()
        : [];
    const result = {};
    for (const version of versions) {
        const name = `migrations/${version}/dev/demo-strings.ts`;
        const file = path.join(srcDir, name);
        const list = fs.existsSync(file) ? (await import(/* @vite-ignore */ pathToFileURL(file).href)).DEMO_STRINGS : undefined;
        if (!Array.isArray(list) || list.length === 0) throw new Error(`no demo data strings in ${name} (its folder has dev code)`);
        result[name] = list;
    }
    return result;
}
