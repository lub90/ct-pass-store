// Tests of the documentation check (scripts/check-docs.mjs). Run: `node --test 'scripts/*.test.mjs'` from the
// repository root. Every file and heading below is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir, devNull } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'check-docs.mjs');

// Isolate from the developer's git configuration.
const baseEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: devNull,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.test',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.test',
};

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, env: baseEnv, encoding: 'utf8' });
}

function write(repo, path, content) {
  const full = join(repo, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

// A repository whose committed files are `files` ({ path: content }).
function makeRepo(t, files) {
  const repo = mkdtempSync(join(tmpdir(), 'check-docs-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  git(repo, 'init', '-q', '-b', 'main');
  for (const [path, content] of Object.entries(files)) write(repo, path, content);
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');
  return repo;
}

function check(repo, args = []) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: repo, env: baseEnv, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

test('clean repo passes', (t) => {
  const repo = makeRepo(t, {
    'a.md': '# Alpha\n\nSee [beta](b.md#second-part) and [back](#alpha).\n',
    'b.md': '# Beta\n\n## Second part\n\n[alpha](a.md#alpha)\n',
  });
  const r = check(repo);
  assert.equal(r.code, 0);
  assert.equal(r.out, '');
  assert.equal(r.err, '');
});

test('missing file is reported', (t) => {
  const repo = makeRepo(t, { 'a.md': '# A\n\n[x](nope.md)\n' });
  const r = check(repo);
  assert.equal(r.code, 1);
  assert.match(r.out, /a\.md:3: broken link: nope\.md/);
});

test('missing reference definition target is reported', (t) => {
  const repo = makeRepo(t, { 'a.md': '# A\n\n[x]: nope.md\n' });
  assert.match(check(repo).out, /a\.md:3: broken link: nope\.md/);
});

test('footnote definitions are not links', (t) => {
  const repo = makeRepo(t, { 'a.md': '# A\n\nText[^1]\n\n[^1]: Some note\n' });
  const r = check(repo);
  assert.equal(r.code, 0);
  assert.equal(r.out, '');
});

test('untracked target counts as missing', (t) => {
  const repo = makeRepo(t, { 'a.md': '[x](b.md)\n' });
  write(repo, 'b.md', '# B\n');
  const r = check(repo);
  assert.equal(r.code, 1);
  assert.match(r.out, /a\.md:1: broken link: b\.md/);
});

test('links resolve relative to the file', (t) => {
  const repo = makeRepo(t, {
    'docs/a.md': '[up](../README.md) [sib](b.md)\n',
    'docs/b.md': '# B\n',
    'README.md': '# R\n',
  });
  assert.equal(check(repo).code, 0);
});

test('missing anchor is reported', (t) => {
  const repo = makeRepo(t, { 'a.md': '[x](b.md#nope)\n', 'b.md': '# B\n' });
  const r = check(repo);
  assert.equal(r.code, 1);
  assert.match(r.out, /a\.md:1: broken anchor: b\.md#nope/);
});

test('GitHub slug rules', (t) => {
  const repo = makeRepo(t, {
    'a.md': [
      '[1](b.md#who-runs-the-setup-the-operator)',
      '[2](b.md#passwörter-verwalten-admins)',
      '[3](b.md#update-1)',
      '[4](b.md#update)',
      '[5](b.md#update-2)',
      '[6](b.md#passw%C3%B6rter-verwalten-admins)',
      '',
    ].join('\n'),
    'b.md': ['# B', '## Who runs the setup: the operator', '## „Passwörter verwalten“ (admins)', '## Update', '## Update', ''].join('\n'),
  });
  const r = check(repo);
  assert.equal(r.out, 'a.md:5: broken anchor: b.md#update-2\n');
});

test('explicit anchors', (t) => {
  const repo = makeRepo(t, {
    'a.md': '[x](b.md#x) [y](b.md#y) [z](b.md#z)\n',
    'b.md': '# B\n\n<a id="x"></a>\n<a name="y"></a>\n',
  });
  assert.equal(check(repo).out, 'a.md:1: broken anchor: b.md#z\n');
});

test('same-file anchor', (t) => {
  const repo = makeRepo(t, { 'a.md': '# Real heading\n\n[x](#nope)\n[y](#real-heading)\n' });
  assert.equal(check(repo).out, 'a.md:3: broken anchor: #nope\n');
});

test('external links are not checked', (t) => {
  const repo = makeRepo(t, {
    'a.md': '[a](https://example.test/x) [b](http://example.test/y) [c](mailto:someone@example.test)\n',
  });
  const r = check(repo);
  assert.equal(r.code, 0);
  assert.equal(r.out, '');
});

test('code is ignored', (t) => {
  const repo = makeRepo(t, {
    'a.md': [
      '# A',
      '```',
      '[x](nope.md)',
      'formerly',
      '```',
      'inline `[y](nope.md)` and `formerly` here',
      '~~~md',
      '[z](nope.md)',
      '~~~',
      '',
    ].join('\n'),
  });
  const r = check(repo);
  assert.equal(r.code, 0);
  assert.equal(r.out, '');
});

test('history markers', (t) => {
  const line = '**New 2026-11-15.** It was formerly different.\n';
  const repo = makeRepo(t, {
    'a.md': `# A\n\n${line}Resolved 2026-01-02 and Formerly.\nnew 2026-01-02 is only a lowercase phrase.\n`,
    'CHANGELOG.md': line,
    'sub/CHANGELOG.md': line,
    'docs/specs/x-design.md': line,
    'docs/specs/x-plan.md': line,
    'docs/specs/x-notes.md': line,
  });
  const r = check(repo);
  assert.equal(r.code, 1);
  assert.equal(
    r.out,
    [
      'a.md:3: history marker: New 2026-11-15',
      'a.md:3: history marker: formerly',
      'a.md:4: history marker: Resolved 2026-01-02',
      'a.md:4: history marker: Formerly',
      'docs/specs/x-notes.md:1: history marker: New 2026-11-15',
      'docs/specs/x-notes.md:1: history marker: formerly',
      '',
    ].join('\n'),
  );
});

test('directory links', (t) => {
  const repo = makeRepo(t, { 'a.md': '[x](src/) [y](src) [z](gone/)\n', 'src/code.txt': 'x\n' });
  assert.equal(check(repo).out, 'a.md:1: broken link: gone/\n');
});

test('output is sorted by path and line; --root checks another directory', (t) => {
  const repo = makeRepo(t, { 'b.md': '[x](n1.md)\n', 'a.md': '\n[x](n2.md)\n[y](n3.md)\n' });
  const other = mkdtempSync(join(tmpdir(), 'check-docs-cwd-'));
  t.after(() => rmSync(other, { recursive: true, force: true }));
  const r = spawnSync(process.execPath, [SCRIPT, '--root', repo], { cwd: other, env: baseEnv, encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.equal(
    r.stdout,
    'a.md:2: broken link: n2.md\na.md:3: broken link: n3.md\nb.md:1: broken link: n1.md\n',
  );
});

test('an unknown option is a usage error (exit 2)', (t) => {
  const repo = makeRepo(t, { 'a.md': '# A\n' });
  assert.equal(check(repo, ['--bogus']).code, 2);
});
