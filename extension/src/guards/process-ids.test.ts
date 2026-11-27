/**
 * Comments and test titles cite the specs (wizard spec, extension spec, threat model), never process IDs that no
 * tracked document defines: review rulings W16–W25, plan tasks („Task 12“), „the plan asks“.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SELF = path.join(import.meta.dirname, 'process-ids.test.ts');

function files(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : files(full);
        return /\.(ts|vue)$/.test(entry.name) ? [full] : [];
    });
}

/** `"<file>:<line>: <text>"` for every line under `dirs` (relative to the extension) that matches `pattern`. */
function hits(pattern: RegExp, dirs: readonly string[]): string[] {
    return dirs
        .flatMap((dir) => files(path.join(ROOT, dir)))
        .filter((file) => file !== SELF)
        .flatMap((file) =>
            fs
                .readFileSync(file, 'utf8')
                .split('\n')
                .flatMap((line, i) => (pattern.test(line) ? [`${path.relative(ROOT, file)}:${i + 1}: ${line.trim()}`] : [])),
        );
}

describe('process IDs', () => {
    it('no comment or test title cites a process ID (W16–W25, Task N, the plan asks)', () => {
        expect(hits(/\bW(1[6-9]|2[0-5])\b|\bTask [0-9]+\b|the plan asks/, ['src', 'e2e'])).toEqual([]);
    });
});
