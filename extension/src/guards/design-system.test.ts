/**
 * The design system comes from `ct-extension-utils` (prefix `ceu`). Its guards check this app's views (host utilities
 * as class names, motion through the token), and no file of the app keeps a design-system class or token under the
 * old prefix `cps` (the app's own classes, like `cps-manage`, do).
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { hostClassViolations, motionViolations } from 'ct-extension-utils/guards';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SRC = path.join(ROOT, 'src');
const E2E = path.join(ROOT, 'e2e');
const LIB = path.dirname(createRequire(import.meta.url).resolve('ct-extension-utils/theme.css'));
const SELF = path.join(import.meta.dirname, 'design-system.test.ts');

function files(dir: string, ext: RegExp): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : files(full, ext);
        return ext.test(entry.name) ? [full] : [];
    });
}

/** The quoted members of a `name: 'a' | 'b'` (or `name?:`) prop type in a component, or `null`. */
function unionOf(source: string, name: string): string[] | null {
    const match = new RegExp(`\\b${name}\\??\\s*:\\s*('[\\w-]+'(?:\\s*\\|\\s*'[\\w-]+')*)`).exec(source);
    return match ? [...match[1]!.matchAll(/'([\w-]+)'/g)].map((m) => m[1]!) : null;
}

/**
 * Every class (without prefix, `''` for the root `.ceu`) and every custom property (without `--ceu-`) the library
 * defines: the selectors and declarations of theme.css, the literal `ceu-*` names in its components, and the
 * modifiers its components build at run time (`ceu-pill--${kind}` for every `kind` of the prop's type).
 */
function designSystemNames(lib: string = LIB): { classes: Set<string>; tokens: Set<string> } {
    const classes = new Set<string>();
    const tokens = new Set<string>();
    const theme = fs.readFileSync(path.join(lib, 'theme.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const [, name] of theme.matchAll(/\.ceu(?:-([\w-]+))?(?![\w-])/g)) classes.add(name ?? '');
    for (const [, name] of theme.matchAll(/--ceu-([\w-]+)/g)) tokens.add(name!);

    const components = files(lib, /\.(vue|ts)$/).filter((f) => !f.endsWith('.test.ts') && !f.includes(`${path.sep}guards${path.sep}`));
    for (const file of components) {
        const source = fs.readFileSync(file, 'utf8');
        for (const [, dashes, name, built] of source.matchAll(/(?<![\w-])(--)?ceu-([\w-]+)(\$\{)?/g)) {
            if (dashes) tokens.add(name!);
            else if (!built) classes.add(name!);
        }
        for (const [, stem, variable] of source.matchAll(/(?<![\w-])ceu-([\w-]*(?:--|__))\$\{\s*(\w+)\s*\}/g)) {
            const members = unionOf(source, variable!);
            if (!members) throw new Error(`${path.basename(file)} builds ceu-${stem}\${${variable}} from a value without a union type`);
            for (const member of members) classes.add(stem! + member);
        }
        // `ceu-f-${id}` and the like (no `--`/`__` before the expression) are element ids, not classes.
    }
    return { classes, tokens };
}

/** `"<line>: <name>"` for every old-prefix use of a design-system name in a text. */
function oldPrefixUses(source: string, names: { classes: Set<string>; tokens: Set<string> }): string[] {
    const found: string[] = [];
    const lines = source.split('\n');
    lines.forEach((line, i) => {
        for (const [whole, dashes, name, built] of line.matchAll(/(?<![\w-])(--)?cps-([\w-]+)(\$\{)?/g)) {
            const set = dashes ? names.tokens : names.classes;
            // A name the view builds at run time (`cps-pill--${kind}`) or matches by prefix (`startsWith('cps-pill--')`)
            // counts if a design-system name starts with it.
            const hit = built || /[-_]$/.test(name!) ? [...set].some((n) => n.startsWith(name!)) : set.has(name!);
            if (hit) found.push(`${i + 1}: ${whole.replace('${', '')}`);
        }
        // The root class: `class="cps …"`, a `.cps` selector, or the string `'cps'` (classList checks).
        if (names.classes.has('') && /(?:class="(?:[^"]*\s)?cps(?=["\s])|(?<![\w-])\.cps(?![\w-])|['"`]cps['"`])/.test(line)) {
            found.push(`${i + 1}: cps (root)`);
        }
    });
    return found;
}

describe('design system from ct-extension-utils', () => {
    it('no view uses a host utility as a class', () => {
        expect(hostClassViolations(SRC)).toEqual([]);
    });

    it('views use the motion token', () => {
        expect(motionViolations(SRC)).toEqual([]);
    });

    it("the extension's own token values name tokens of the library and load after its theme.css (spec 9.4)", () => {
        const own = fs.readFileSync(path.join(SRC, 'theme.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
        const set = [...own.matchAll(/--ceu-([\w-]+)\s*:/g)].map((m) => m[1]!);
        expect(set).toEqual(['create']);
        for (const name of set) expect(designSystemNames().tokens).toContain(name);
        const main = fs.readFileSync(path.join(SRC, 'main.ts'), 'utf8');
        expect(main.indexOf("import './theme.css'")).toBeGreaterThan(main.indexOf("import 'ct-extension-utils/theme.css'"));
    });

    it('the library names include theme.css, its components and the modifiers they build at run time (self-check)', () => {
        const { classes, tokens } = designSystemNames();
        expect(classes).toContain('');
        expect(classes).toContain('btn--primary');
        expect(classes).toContain('form-actions');
        expect(classes).toContain('confirm__dialog');
        expect(classes).toContain('pill--neutral');
        expect(classes).toContain('status--empty');
        expect(classes).toContain('banner--info');
        expect(classes).not.toContain('pill--');
        // Element ids built at run time (`ceu-s-${useId()}`, `ceu-pp-${uid}`) are not classes.
        expect(classes).not.toContain('s-');
        expect(classes).not.toContain('pp-');
        expect(tokens).toContain('transition');
        expect(tokens).toContain('space-2');
    });

    it('the old-prefix detector fires on design-system names only (self-check)', () => {
        const names = designSystemNames();
        const sample = [
            '<div class="cps cps-app__dialogs"><span class="cps-pill cps-pill--neutral" /></div>',
            "expect(el.classes()).toContain('cps-status--empty'); host.classList.contains('cps');",
            '.cps .cps-form-actions { gap: var(--cps-space-2); } .cps-manage { color: red; }',
            'const c = `cps-banner--${kind}`; const own = `cps-groupchange-${x}`;',
            "classes().find((c) => c.startsWith('cps-pill--')); id.startsWith('cps-setup-');",
        ].join('\n');
        expect(oldPrefixUses(sample, names)).toEqual([
            '1: cps-pill',
            '1: cps-pill--neutral',
            '1: cps (root)',
            '2: cps-status--empty',
            '2: cps (root)',
            '3: cps-form-actions',
            '3: --cps-space-2',
            '3: cps (root)',
            '4: cps-banner--',
            '5: cps-pill--',
        ]);
    });

    it('no design-system class keeps the old prefix', () => {
        const names = designSystemNames();
        const scanned = [...files(SRC, /\.(vue|ts|css|js)$/), ...files(E2E, /\.(ts|js)$/)].filter((f) => f !== SELF);
        expect(scanned.length).toBeGreaterThan(50);
        const bad = scanned.flatMap((file) =>
            oldPrefixUses(fs.readFileSync(file, 'utf8'), names).map((use) => `${path.relative(ROOT, file)}:${use}`),
        );
        expect(bad).toEqual([]);
    });
});
