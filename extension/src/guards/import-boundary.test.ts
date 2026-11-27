/**
 * Import boundaries of the wizard folders (wizard spec 10, extension spec 12.3): the shared steps in `src/wizard/steps/`
 * don't depend on the setup's flow, and `src/migrations/` reaches into `src/setup/` only for the provisioning code.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(import.meta.dirname, '..');

/** What `src/migrations/` may import from `src/setup/` (provisioning, rights, plan data), as paths below `src/`. */
const MIGRATION_ALLOWED_SETUP = [/^setup\/provision\//, /^setup\/(rights|check-rights|facts|plan|session|group-change)(\.ts)?$/];

/** The module an import specifier points to, as a path below `src/` without a leading `./`; `null` for packages. */
export function resolveImport(fromFile: string, specifier: string): string | null {
    if (specifier.startsWith('@/')) return specifier.slice(2);
    if (!specifier.startsWith('.')) return null;
    return path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), specifier));
}

/** Why `fromFile` (below `src/`, posix) may not import `specifier`, or `null` when it may. */
export function boundaryViolation(fromFile: string, specifier: string): string | null {
    const target = resolveImport(fromFile, specifier);
    if (target === null) return null;
    if (fromFile.startsWith('migrations/') && target.startsWith('setup/')) {
        if (target.startsWith('setup/pages/') || target.startsWith('setup/SetupView')) return 'migration imports setup pages or flow';
        if (!MIGRATION_ALLOWED_SETUP.some((allowed) => allowed.test(target))) return 'migration imports outside the setup allowlist';
    }
    if (fromFile.startsWith('wizard/steps/') && (target.startsWith('setup/pages/') || target.startsWith('setup/SetupView'))) {
        return 'shared step imports the setup flow';
    }
    return null;
}

function files(dir: string): string[] {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return files(full);
        return /\.(ts|vue)$/.test(entry.name) ? [full] : [];
    });
}

/** `from '…'`, bare `import '…'` and `import('…')`. */
const imports = (f: string) =>
    [...fs.readFileSync(f, 'utf8').matchAll(/\bfrom\s+['"]([^'"]+)['"]|\bimport\s*\(?\s*['"]([^'"]+)['"]/g)].map((m) => m[1] ?? m[2]!);

function violationsIn(folder: string): string[] {
    return files(path.join(SRC, folder)).flatMap((f) => {
        const from = path.relative(SRC, f).split(path.sep).join('/');
        return imports(f).flatMap((spec) => {
            const why = boundaryViolation(from, spec);
            return why ? [`${from} -> ${spec}: ${why}`] : [];
        });
    });
}

describe('import boundary checker (self-check)', () => {
    it('resolves alias and relative specifiers, ignores packages', () => {
        expect(resolveImport('migrations/v0.0.0/A.vue', '@/setup/rights')).toBe('setup/rights');
        expect(resolveImport('migrations/v0.0.0/pages/A.vue', '../../../setup/rights')).toBe('setup/rights');
        expect(resolveImport('migrations/v0.0.0/A.vue', 'vue')).toBeNull();
    });

    it('allows migration to use provisioning, the listed setup modules and every other folder', () => {
        for (const spec of ['@/setup/provision/groups', '@/setup/rights', '@/setup/check-rights', '@/setup/facts', '@/setup/plan', '@/setup/session', '@/setup/group-change', '@/wizard/steps/GroupsPage.vue', '@/backup/collect', 'ct-utils', '../../setup/rights']) {
            expect(boundaryViolation('migrations/v0.0.0/MigrationView.vue', spec), spec).toBeNull();
        }
    });

    it('applies the migration rules to every migration folder', () => {
        expect(boundaryViolation('migrations/v0.1.0/MigrationView.vue', '@/setup/SetupView.vue')).not.toBeNull();
        expect(boundaryViolation('migrations/v0.1.0/MigrationView.vue', '@/setup/provision/groups')).toBeNull();
    });

    it('refuses migration importing setup pages, the setup view or other setup modules', () => {
        for (const spec of ['@/setup/pages/KeyPage.vue', '../../setup/pages/DonePage.vue', '@/setup/SetupView.vue', '@/setup/other', '@/setup/rights-doc']) {
            expect(boundaryViolation('migrations/v0.0.0/MigrationView.vue', spec), spec).not.toBeNull();
        }
    });

    it('refuses shared steps importing the setup pages or view, but allows the setup modules', () => {
        expect(boundaryViolation('wizard/steps/GroupsPage.vue', '@/setup/pages/KeyPage.vue')).not.toBeNull();
        expect(boundaryViolation('wizard/steps/GroupsPage.vue', '../../setup/SetupView.vue')).not.toBeNull();
        expect(boundaryViolation('wizard/steps/GroupsPage.vue', '@/setup/provision/groups')).toBeNull();
        expect(boundaryViolation('wizard/steps/GroupsPage.vue', '@/setup/plan')).toBeNull();
    });

    it('does not restrict other folders', () => {
        expect(boundaryViolation('setup/SetupView.vue', '@/wizard/steps/GroupsPage.vue')).toBeNull();
        expect(boundaryViolation('setup/SetupView.vue', './pages/KeyPage.vue')).toBeNull();
    });
});

describe('import boundaries', () => {
    it('src/migrations/ imports from src/setup/ only the provisioning code and the listed modules', () => {
        expect(files(path.join(SRC, 'migrations', 'v0.0.0')).length).toBeGreaterThan(20);
        expect(violationsIn('migrations')).toEqual([]);
    });

    it('src/wizard/steps/ does not depend on the setup flow', () => {
        expect(violationsIn('wizard/steps')).toEqual([]);
    });
});
