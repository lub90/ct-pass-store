/**
 * Comments and test titles cite the specs (wizard spec, extension spec, threat model), never process IDs that no
 * tracked document defines: review rulings W16–W25, plan tasks („Task 12“), „the plan asks“, and the labels of code
 * reviews (F1–F8, I1–I8, M1–M11, m-numbers, „point A/B“, „round 2“, „Review Focus 1“, „controller ruling“,
 * „security review“ as a citation).
 *
 * The review-ID pattern is deliberately narrow so legitimate code never matches:
 * - `F1`–`F8`, `I1`–`I8`, `M1`–`M11` (optionally with a letter, as in `F2a`) only as a whole word. Real identifiers
 *   (`AbortController`, `I18n`, hex colours, `F12` as a key name, `M12`) don't fit that shape.
 * - `m<digits>` (a low-case review number such as `m17`) only when it is not a quoted string, so test data like
 *   `name: 'm2'` or a unit like `5m` (a digit before the `m`, no word boundary) stays out.
 * - The phrases only in the forms reviews used: `point A`, `point B`, `point-A`, `fix round`, `round <n>`,
 *   `Review Focus <n>`, `Final review`, `security review`, `controller ruling`, `ruling`. Whitespace between their
 *   words may span a line break and a comment lead (`* ` or `// `).
 * Backend counterpart: `backend/tests/Unit/Guards/ProcessIdsTest.php`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SELF = path.join(import.meta.dirname, 'process-ids.test.ts');

/** Whitespace between the words of a phrase, also across a line break and its comment lead (`* ` or `// `). */
const GAP = String.raw`(?:\s+(?:(?:\*|\/\/)\s+)?)`;

const REVIEW_ID = String.raw`\b(?:[FI][1-8]|M(?:[1-9]|1[01]))[ab]?\b|(?<!['"\w])m[0-9]+[ab]?\b(?!['"])`;
const REVIEW_PHRASE = [
    `[Pp]oint[- ][AB]\\b`,
    `fix${GAP}round\\b`,
    `\\bround\\s+[0-9]`,
    `Review${GAP}Focus\\s+[0-9]`,
    `Final${GAP}review\\b`,
    `security${GAP}review\\b`,
    `\\b[Rr]uling\\b`,
].join('|');
const PATTERN = new RegExp(String.raw`\bW(?:1[6-9]|2[0-5])\b|\bTask [0-9]+\b|the plan asks|` + REVIEW_ID + '|' + REVIEW_PHRASE, 'g');

function files(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : files(full);
        return /\.(ts|vue)$/.test(entry.name) ? [full] : [];
    });
}

/** `"<file>:<line>: <text>"` for every match of `pattern` in a file under `dirs` (relative to the extension). */
function hits(pattern: RegExp, dirs: readonly string[]): string[] {
    return dirs
        .flatMap((dir) => files(path.join(ROOT, dir)))
        .filter((file) => file !== SELF)
        .flatMap((file) => {
            const text = fs.readFileSync(file, 'utf8');
            const lines = text.split('\n');
            return [...text.matchAll(pattern)].map((m) => {
                const line = text.slice(0, m.index).split('\n').length;
                return `${path.relative(ROOT, file)}:${line}: ${lines[line - 1]?.trim()}`;
            });
        });
}

describe('process IDs', () => {
    it('no comment or test title cites a process ID (W16–W25, Task N, the plan asks, review IDs)', () => {
        expect(hits(PATTERN, ['src', 'e2e'])).toEqual([]);
    });

    it('the pattern finds each form of a review ID', () => {
        for (const text of [
            '// F1: the host',
            'describe("x (I3)", () => {})',
            '* (security M1: no page)',
            '// M11 is the last one',
            '* the migration (m17)',
            '// m51: the new service user',
            'it("a v2 file (F2a)", () => {})',
            '* point A review',
            '* (spec 6.2, point B E1)',
            'describe("point-A review: x")',
            "describe('x (fix round 1)')",
            "describe('Zugriff: round 2')",
            '* (Review Focus 1)',
            '* (controller ruling for M4)',
            '// Final review I3: usually',
            '* (security review Q3a).',
            '* the final ruling',
            '* (security\n * review F3)',
            '* the fix\n // round 2',
            '* Point-B audit',
        ]) {
            expect(text.match(PATTERN), text).not.toBeNull();
        }
    });

    it('the pattern skips real identifiers and defined IDs', () => {
        for (const text of [
            'const controller = new AbortController();',
            "{ name: 'm2', message: 'm' }",
            'timeout: 5m',
            'color: #F1F1F1; key: F12; I18n',
            'E8, E15, spec 7.2, W1, W15, CC-22, AZ-10, #42, Q20, O1, S1',
            'Math.round(x); rounds; around 2',
            'the security reviewer, a review of the point',
        ]) {
            expect(text.match(PATTERN), text).toBeNull();
        }
    });
});
