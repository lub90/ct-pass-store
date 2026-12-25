/**
 * Guard (extension spec 13.4.6, wizard spec 13): the rights table in the user guide is the table in `rights.ts`, both
 * ways. Each table row names a row id, who holds it, one or more rights as `module:key` and what they apply to; the
 * last column (why) is free text.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { OWN_DATA_LEVEL, RIGHTS, rightKey, type RightHolder, type RightRow } from './rights';

const GUIDE = resolve(__dirname, '../../docs/user-guide.md');
const HEADING = '### Rights the setup grants';

const HOLDERS: Record<RightHolder, string> = { users: 'users group', admins: 'admin group', serviceUser: 'service user', operator: 'operator' };

function target(on: RightRow['on']): string {
    if (on === null) return '–';
    if (on === 'oauthClient') return 'the backend’s OAuth client';
    if (on === 'usersGroup') return 'the users group';
    if (on === 'allDepartments') return 'every department';
    if (on === 'ownData') return `level ${OWN_DATA_LEVEL}`;
    return on.map((name) => `\`${name}\``).join(', ');
}

/** `id | holder | module:key | on`, one per right of a row. */
const entry = (id: string, holder: string, right: string, on: string): string => [id, holder, right, on].join(' | ');

function fromCode(): string[] {
    return RIGHTS.map((r) => entry(r.id, HOLDERS[r.holder], rightKey(r), target(r.on))).sort();
}

/** The first table after the heading: the header row, the separator, then one line per row until the table ends. */
function fromGuide(markdown: string): string[] {
    const lines = markdown.split('\n');
    const start = lines.indexOf(HEADING);
    if (start === -1) throw new Error(`The user guide has no „${HEADING}“`);
    const first = lines.findIndex((l, i) => i > start && l.startsWith('|'));
    if (first === -1) throw new Error(`No table after „${HEADING}“`);
    const end = lines.findIndex((l, i) => i > first && !l.startsWith('|'));
    return lines
        .slice(first + 2, end === -1 ? undefined : end)
        .flatMap((line) => {
            const cells = line.split('|').slice(1, -1).map((c) => c.trim());
            if (cells.length !== 5) throw new Error(`Not five cells: ${line}`);
            const [id, holder, rights, on] = cells as [string, string, string, string];
            const keys = [...rights.matchAll(/`([^`]+)`/g)].map((m) => m[1]!);
            if (keys.length === 0) throw new Error(`No right in: ${line}`);
            return keys.map((key) => entry(id, holder, key, on));
        })
        .sort();
}

describe('the rights table in the user guide', () => {
    it('lists exactly the rights of rights.ts, both ways', () => {
        const guide = fromGuide(readFileSync(GUIDE, 'utf8'));
        expect(guide.length).toBeGreaterThan(0);
        expect(guide).toEqual(fromCode());
    });

    it('notices a right the guide adds, and one it leaves out', () => {
        const markdown = readFileSync(GUIDE, 'utf8');
        const row = markdown.split('\n').find((l) => l.startsWith('| S3 |'))!;
        expect(fromGuide(markdown.replace(row, row.replace('`ctpassstore:delete custom data`', '`ctpassstore:delete custom data`, `ctpassstore:edit custom category`')))).not.toEqual(fromCode());
        expect(fromGuide(markdown.replace(`${row}\n`, ''))).not.toEqual(fromCode());
    });
});
