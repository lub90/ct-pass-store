/**
 * `OUTDATED_BACKUP` (wizard spec 7 „Folder, hooks and deletion“): the support of at most one migration. A second entry
 * in `SUPPORT` fails at module load instead of being ignored; none (once the folder is deleted) gives `undefined`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { singleSupport, type OutdatedBackup } from './outdated';

const support = (name: string) => ({ texts: { halfMigrated: name } }) as unknown as OutdatedBackup;

describe('singleSupport', () => {
    it('gives undefined without a migration and the one support with one', () => {
        expect(singleSupport([])).toBeUndefined();
        const one = support('a');
        expect(singleSupport([one])).toBe(one);
    });

    it('fails loudly on more than one entry', () => {
        expect(() => singleSupport([support('a'), support('b')])).toThrow(/SUPPORT.*more than one/);
    });

    it('is what OUTDATED_BACKUP is made of', () => {
        const source = fs.readFileSync(path.join(import.meta.dirname, 'outdated.ts'), 'utf8');
        expect(source).toMatch(/^export const OUTDATED_BACKUP: OutdatedBackup \| undefined = singleSupport\(SUPPORT\);$/m);
    });
});
