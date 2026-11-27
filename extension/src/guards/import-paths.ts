import path from 'node:path';

/** The module an import specifier points to, as a path below `src/` without a leading `./`; `null` for packages. */
export function resolveImport(fromFile: string, specifier: string): string | null {
    if (specifier.startsWith('@/')) return specifier.slice(2);
    if (!specifier.startsWith('.')) return null;
    return path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), specifier));
}
