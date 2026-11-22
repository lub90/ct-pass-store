#!/usr/bin/env node
// Documentation check for the tracked Markdown files.
//
//   node scripts/check-docs.mjs [--root <dir>]
//
// Rules (code blocks and inline code spans are ignored by all of them):
//   - links:   every inline link and reference definition that is not http(s):, mailto: or a bare "#anchor" must point
//              to a tracked file or to a directory that contains tracked files (resolved relative to the file);
//   - anchors: "file.md#a" and "#a" need a heading of that file whose GitHub slug is "a", or an <a id/name="a">;
//   - history: dated status markers ("New 2026-11-15", ...) and the word "formerly" don't belong in current docs.
//              Not checked: CHANGELOG.md and the in-progress feature files docs/specs/*-design.md and *-plan.md.
// Output: one line "<path>:<line>: <message>" per problem, sorted by path and line; exit 1. Clean: no output, exit 0.
// Exit code 2: usage or git error.
import { execFileSync } from 'node:child_process';
import { readFileSync, lstatSync } from 'node:fs';
import { join, resolve, posix } from 'node:path';

const DATED = /\b(?:New|Updated|Resolved|Correction|Approved|Proposed)\s+\d{4}-\d{2}-\d{2}/g; // case-sensitive
const FORMERLY = /\bformerly\b/gi;
const HISTORY_EXEMPT = /(?:^|\/)CHANGELOG\.md$|^docs\/specs\/[^/]*-(?:design|plan)\.md$/;

class UsageError extends Error {}

function parseArgs(argv) {
  if (argv.length === 0) return { root: null };
  if (argv.length === 2 && argv[0] === '--root' && argv[1]) return { root: resolve(argv[1]) };
  throw new UsageError('usage: check-docs.mjs [--root <dir>]');
}

function git(args, cwd) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch {
    throw new UsageError(`check-docs: git ${args[0]} failed`);
  }
}

// GitHub's heading anchor: lowercase, keep letters, digits, space, "-" and "_", spaces become "-".
function slug(text) {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N} _-]/gu, '')
    .replace(/ /g, '-');
}

// Lines of a file outside fenced code blocks; inline code spans are blanked (same length, so columns stay put).
function prose(text) {
  const out = [];
  let fence = null;
  text.split(/\r?\n/).forEach((line, i) => {
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length && /^\s*$/.test(line.slice(m[0].length))) fence = null;
      return;
    }
    if (m) {
      fence = m[1];
      return;
    }
    out.push({ n: i + 1, raw: line, text: line.replace(/(`+)(.+?)\1(?!`)/g, (s) => ' '.repeat(s.length)) });
  });
  return out;
}

function anchorsOf(lines) {
  const anchors = new Set();
  const seen = new Map();
  for (const { raw, text } of lines) {
    const h = /^ {0,3}#{1,6}[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(raw);
    if (h) {
      // Link syntax and code backticks fall away; the rest is slugged as it stands.
      const base = slug(h[1].replace(/\[([^\]]*)\]\([^)]*\)/g, '$1'));
      const count = seen.get(base) ?? 0;
      seen.set(base, count + 1);
      anchors.add(count === 0 ? base : `${base}-${count}`);
    }
    for (const a of text.matchAll(/<a\s[^>]*\b(?:id|name)\s*=\s*["']([^"']+)["']/gi)) anchors.add(a[1]);
  }
  return anchors;
}

function decode(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const root = opts.root ?? git(['rev-parse', '--show-toplevel'], process.cwd()).trim();
  const tracked = git(['ls-files', '-z'], root).split('\0').filter(Boolean);
  const files = new Set(tracked);
  const dirs = new Set();
  for (const f of tracked) for (let d = posix.dirname(f); d !== '.' && !dirs.has(d); d = posix.dirname(d)) dirs.add(d);

  const docs = new Map(); // path -> prose lines
  for (const f of tracked.filter((p) => p.endsWith('.md'))) {
    try {
      if (!lstatSync(join(root, f)).isFile()) continue;
      docs.set(f, prose(readFileSync(join(root, f), 'utf8')));
    } catch {
      // deleted in the work tree but still tracked: nothing to check
    }
  }
  const anchorCache = new Map();
  const anchorsFor = (f) => {
    if (!anchorCache.has(f)) anchorCache.set(f, anchorsOf(docs.get(f)));
    return anchorCache.get(f);
  };

  const problems = [];
  const report = (path, line, message) => problems.push({ path, line, message });

  for (const [file, lines] of docs) {
    for (const { n, text } of lines) {
      const targets = [];
      for (const m of text.matchAll(/\[[^\]]*\]\(\s*(<[^>]*>|[^)\s]*)[^)]*\)/g)) targets.push(m[1].replace(/^<|>$/g, ''));
      const def = /^ {0,3}\[(?!\^)[^\]]+\]:\s*(<[^>]*>|\S+)/.exec(text);
      if (def) targets.push(def[1].replace(/^<|>$/g, ''));

      for (const target of targets) {
        if (!target || /^(?:https?:|mailto:)/i.test(target)) continue;
        const hash = target.indexOf('#');
        const pathPart = decode(hash < 0 ? target : target.slice(0, hash));
        const anchor = hash < 0 ? null : decode(target.slice(hash + 1));
        let dest = file;
        if (pathPart) {
          dest = pathPart.startsWith('/') ? posix.normalize(pathPart.slice(1)) : posix.join(posix.dirname(file), pathPart);
          dest = dest.replace(/\/+$/, '');
          const inside = dest !== '..' && !dest.startsWith('../');
          if (!inside || !(files.has(dest) || dirs.has(dest) || dest === '.')) {
            report(file, n, `broken link: ${target}`);
            continue;
          }
        }
        if (anchor && docs.has(dest) && !anchorsFor(dest).has(anchor)) report(file, n, `broken anchor: ${target}`);
      }

      if (!HISTORY_EXEMPT.test(file)) {
        const found = [...text.matchAll(DATED), ...text.matchAll(FORMERLY)].sort((a, b) => a.index - b.index);
        for (const m of found) report(file, n, `history marker: ${m[0]}`);
      }
    }
  }

  problems.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
  if (problems.length === 0) return 0;
  process.stdout.write(problems.map((p) => `${p.path}:${p.line}: ${p.message}`).join('\n') + '\n');
  return 1;
}

try {
  process.exitCode = main();
} catch (err) {
  process.stderr.write(err instanceof UsageError ? `${err.message}\n` : `check-docs: internal error (${err?.name})\n`);
  process.exitCode = 2;
}
