/**
 * Comments and test titles cite the specs (wizard spec, extension spec, threat model), never process IDs that no
 * tracked document defines: review rulings W16–W25, plan tasks („Task 12“), „the plan asks“, and the labels of code
 * reviews (F1–F8, I1–I8, M1–M11, N1, S-N3, T2, M-d, R1–R4, Q3a, m-numbers, „point A/B“, „round 2“, „Review Focus 1“,
 * „controller ruling“, „security review“ as a citation). Scanned: `src`, `e2e`, `scripts` and `tests` (`.ts`, `.vue`,
 * `.js`, `.mjs`), without `node_modules`.
 *
 * The review-ID pattern is deliberately narrow so legitimate code and defined IDs never match:
 * - Each ID form only as a whole word and only in its review shape: `F1`–`F8`, `I1`–`I8`, `M1`–`M11` (optionally with
 *   a letter, as in `F2a`); `N<n>` and `S-N<n>`; `T1`–`T99` (not `T00`, as in an ISO time); `M-<letter>`; `R1`–`R9`;
 *   `Q<n>` only with a letter suffix (`Q3a`: the plain Q-numbers of the backend spec are defined and stay). The
 *   defined IDs (`W1`–`W15`, `S1`–`S4`, `O1`, `E8`, `CC-22`, `AZ-10`, `#42`) don't fit any of these shapes, nor do real
 *   identifiers (`AbortController`, `I18n`, hex colours, `F12` as a key name, `M12`).
 * - `m<digits>` (a low-case review number such as `m17`) only when it is not a quoted or backticked token, so test
 *   data like `name: 'm2'` or `` `m2` `` and units like `5m` (a digit before the `m`) stay out.
 * - The phrases only in the forms reviews used: `point A`, `point B`, `point-A` (not „endpoint A“), `fix round`,
 *   `round <n>`, `Review Focus <n>`, `Final review`, `security review`, `ruling`. Whitespace between their words may
 *   span a line break and a comment lead (`* ` or `// `). Accepted trade-off: `round <n>` also flags prose such as
 *   „round 2 digits“; reword it („two decimals“) instead of widening the pattern.
 * - Accepted trade-off: `T<n>`, `M-<letter>`, `N<n>` and `R<n>` are not limited to a citation context (reviews cited
 *   them in parentheses, after a colon and mid-sentence alike), so a TypeScript generic such as `<T1, T2>`, a date
 *   format such as `yyyy-M-d` or a label such as `N2` in code is flagged too. Reword the code (`<K, V>`, `year-month-day`)
 *   rather than widen the pattern.
 * Backend counterpart: `backend/tests/Unit/Guards/ProcessIdsTest.php`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SELF = path.join(import.meta.dirname, 'process-ids.test.ts');

/** Whitespace between the words of a phrase, also across a line break and its comment lead (`* ` or `// `). */
const GAP = String.raw`(?:\s+(?:(?:\*|\/\/)\s+)?)`;

const REVIEW_ID = [
    String.raw`\b(?:[FI][1-8]|M(?:[1-9]|1[01]))[ab]?\b`,
    String.raw`\b(?:S-)?N[0-9]+\b`,
    String.raw`\bT[1-9][0-9]?\b`,
    String.raw`\bM-[a-z]\b`,
    String.raw`\bR[1-9]\b`,
    String.raw`\bQ[0-9]+[ab]\b`,
    String.raw`(?<!['"\x60\w])m[0-9]+[ab]?\b(?!['"\x60])`,
].join('|');
const REVIEW_PHRASE = [
    `\\b[Pp]oint[- ][AB]\\b`,
    `[Ff]ix${GAP}round\\b`,
    `\\bround\\s+[0-9]`,
    `Review${GAP}Focus\\s+[0-9]`,
    `Final${GAP}review\\b`,
    `[Ss]ecurity${GAP}review\\b`,
    `\\b[Rr]uling\\b`,
].join('|');
const PATTERN = new RegExp(String.raw`\bW(?:1[6-9]|2[0-5])\b|\bTask [0-9]+\b|the plan asks|` + REVIEW_ID + '|' + REVIEW_PHRASE, 'g');

/** The folders the guard scans, relative to the extension; the scope test checks this same list. */
const SCANNED_DIRS = ['src', 'e2e', 'scripts', 'tests'] as const;

function files(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : files(full);
        return /\.(ts|vue|js|mjs)$/.test(entry.name) ? [full] : [];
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
        expect(hits(PATTERN, SCANNED_DIRS)).toEqual([]);
    });

    // [text, the exact text the pattern must find]: one row per alternative, so narrowing or deleting any of them fails.
    it('the pattern finds each form of a process ID', () => {
        const forms: [string, string][] = [
            ['* (W16)', 'W16'],
            ['// W25', 'W25'],
            ['* see Task 12', 'Task 12'],
            ['* as the plan asks', 'the plan asks'],
            ['// F1: the host', 'F1'],
            ['// F8', 'F8'],
            ['(I3)', 'I3'],
            ['(I8)', 'I8'],
            ['* (security M1: no page)', 'M1'],
            ['// M11 is the last one', 'M11'],
            ['it("a v2 file (F2a)", () => {})', 'F2a'],
            ['* the migration (m17)', 'm17'],
            ['// m51: the new service user', 'm51'],
            ['* (N1)', 'N1'],
            ['it("a name (S-N3)")', 'S-N3'],
            ['it("cuts to 40 (T2)")', 'T2'],
            ['it("a creator (M-d)")', 'M-d'],
            ['describe("retired fields (R3)")', 'R3'],
            ['// Q3a: the warning', 'Q3a'],
            ['* point A review', 'point A'],
            ['* (spec 6.2, point B E1)', 'point B'],
            ['describe("point-A review: x")', 'point-A'],
            ['* Point-B audit', 'Point-B'],
            ["describe('x (fix round 1)')", 'fix round'],
            ["describe('Zugriff: round 2')", 'round 2'],
            ['* (Review Focus 1)', 'Review Focus 1'],
            ['// Final review: usually', 'Final review'],
            ['* (security review).', 'security review'],
            ['* the Ruling', 'Ruling'],
            ['* (controller ruling)', 'ruling'],
            ['* (security\n // review F3)', 'security\n // review'],
            ['* the\n * round 2 check', 'round 2'],
            ['* the fix\n // round', 'fix\n // round'],
            ['the round\n2 check', 'round\n2'],
            ['// Fix round 1', 'Fix round'],
            ['// Security review: x', 'Security review'],
            ['a generic <T1, T2> is flagged on purpose (reword it)', 'T1'],
            ['a format yyyy-M-d is flagged on purpose (reword it)', 'M-d'],
            ['* Review\n * Focus 4', 'Review\n * Focus 4'],
        ];
        for (const [text, found] of forms) expect(text.match(PATTERN)?.[0], text).toBe(found);
    });

    it('scans the folders and file types it promises', () => {
        const scanned = SCANNED_DIRS.flatMap((dir) => files(path.join(ROOT, dir)).map((f) => path.relative(ROOT, f)));
        expect(scanned).toEqual(
            expect.arrayContaining([
                'scripts/check-dist.js',
                'scripts/build.test.ts',
                'tests/contract/patience.ts',
                'src/migrations/v0.0.0/MigrationView.vue',
                'src/guards/process-ids.test.ts',
            ]),
        );
        expect(scanned.some((f) => f.includes('node_modules'))).toBe(false);
        expect(scanned.some((f) => f.startsWith('e2e/'))).toBe(true);
    });

    it('the pattern skips real identifiers and defined IDs', () => {
        for (const text of [
            'W26',
            'W5, W15, S1, S4, O1, E8, E15, spec 7.2',
            'F9',
            'I9',
            'M12',
            "name: 'm2', message: 'm'",
            'the file `m2`',
            "'m2",
            "m2'",
            '`m2',
            'm2`',
            'R10',
            'R0',
            'timeout: 5m',
            'the endpoint A',
            'const controller = new AbortController();',
            'CC-22, AZ-10, Q3, Q20, #42',
            'color: #F1F1F1; key: F12; I18n',
            'new Date(`${text}T00:00:00Z`)',
            'Math.round(x); rounds; around 2',
            'the security reviewer, a review of the point',
        ]) {
            expect(text.match(PATTERN), text).toBeNull();
        }
    });
});
