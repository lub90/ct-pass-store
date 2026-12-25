// Tests of scripts/ci-needed.mjs and of the jobs that use it in backend.yml and extension.yml.
// Run: `node --test 'scripts/*.test.mjs'` from the repository root.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir, devNull } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, 'ci-needed.mjs');

// Isolate from the developer's git configuration.
const env = {
  ...process.env,
  GIT_CONFIG_GLOBAL: devNull,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.test',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.test',
};

const WORKFLOW = `on:
  push:
    paths:
      - 'part/**'
      # A comment between the entries.
      - 'shared/one.json'
  pull_request:
  schedule:
    - cron: '17 5 * * 1'
`;

const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' });

function commit(repo, message, files) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    if (content === null) rmSync(join(repo, path));
    else writeFileSync(join(repo, path), content);
  }
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', message, '--allow-empty');
}

// A repository whose HEAD is what GitHub checks out for a pull request: the merge of the branch into its base.
// The base has moved on after the branch was made.
function pullRequest(t, change, { base = {}, workflow = WORKFLOW } = {}) {
  const repo = mkdtempSync(join(tmpdir(), 'ci-needed-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  git(repo, 'init', '-q', '-b', 'main');
  commit(repo, 'start', { 'w.yml': workflow, 'part/a/b.txt': 'a', 'shared/one.json': '1', 'other.md': 'o' });
  git(repo, 'checkout', '-qb', 'topic');
  commit(repo, 'topic', change);
  git(repo, 'checkout', '-q', 'main');
  commit(repo, 'base', base);
  git(repo, 'merge', '-q', '--no-ff', '-m', 'merge', 'topic');
  return repo;
}

function run(repo, event = 'pull_request', args = ['w.yml']) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: repo, env: { ...env, GITHUB_EVENT_NAME: event }, encoding: 'utf8' });
  return { code: r.status, out: r.stdout };
}

for (const [name, change, needed] of [
  ['a file in a listed folder', { 'part/a/b.txt': 'changed' }, true],
  ['a new file in a listed folder', { 'part/new.txt': 'n' }, true],
  ['a deleted file in a listed folder', { 'part/a/b.txt': null }, true],
  ['a file moved out of a listed folder', { 'part/a/b.txt': null, 'moved.txt': 'a' }, true],
  ['a listed file', { 'shared/one.json': '2' }, true],
  ['a listed file next to an unlisted one', { 'other.md': 'p', 'shared/one.json': '2' }, true],
  ['only an unlisted file', { 'other.md': 'p' }, false],
  ['an unlisted file next to a listed one', { 'shared/two.json': '2' }, false],
  ['a folder whose name only starts like a listed one', { 'part-two/a.txt': 'x' }, false],
  ['a folder of the listed name deeper down', { 'sub/part/a.txt': 'x' }, false],
  ['no file at all', {}, false],
]) {
  test(`pull request that changes ${name}: needed=${needed}`, (t) => {
    assert.deepEqual(run(pullRequest(t, change)), { code: 0, out: `needed=${needed}\n` });
  });
}

test('what only the base branch changed does not count', (t) => {
  const repo = pullRequest(t, { 'other.md': 'p' }, { base: { 'part/a/b.txt': 'base' } });
  assert.deepEqual(run(repo), { code: 0, out: 'needed=false\n' });
});

test('every other event needs the checks: its trigger has decided already', (t) => {
  const repo = pullRequest(t, { 'other.md': 'p' });
  for (const event of ['push', 'schedule', 'workflow_dispatch', '']) {
    assert.deepEqual(run(repo, event), { code: 0, out: 'needed=true\n' }, event);
  }
});

test('anything unclear fails instead of skipping the checks', (t) => {
  const failed = { code: 1, out: '' };
  const unclear = (workflow) => run(pullRequest(t, { 'other.md': 'p' }, { workflow }));
  assert.deepEqual(unclear('on:\n  push:\n  pull_request:\n'), failed, 'no paths');
  assert.deepEqual(unclear("on:\n  pull_request:\n    paths:\n      - 'part/**'\n"), failed, 'paths of another trigger');
  assert.deepEqual(unclear("on:\n  push:\n    paths:\n      - '!part/**'\n"), failed, 'negated pattern');
  assert.deepEqual(unclear("on:\n  push:\n    paths:\n      - 'part/**'\n      - unquoted\n"), failed, 'unreadable entry');

  const repo = pullRequest(t, { 'other.md': 'p' });
  assert.deepEqual(run(repo, 'pull_request', ['missing.yml']), failed, 'missing workflow');
  assert.deepEqual(run(repo, 'pull_request', []), failed, 'no argument');
  git(repo, 'checkout', '-q', 'topic');
  assert.deepEqual(run(repo), failed, 'HEAD is no merge commit');
});

// The workflows themselves: without these properties a required check never reports, or reports green for a failure.
for (const part of ['backend', 'extension']) {
  const text = readFileSync(join(HERE, `../.github/workflows/${part}.yml`), 'utf8');
  const job = text.slice(text.indexOf(`\n  ${part}-ok:\n`));

  test(`${part}.yml starts on every pull request`, () => {
    assert.match(text, /\n {2}pull_request:\n(?! {4})/);
    assert.match(text, new RegExp(`node scripts/ci-needed\\.mjs \\.github/workflows/${part}\\.yml >> "\\$GITHUB_OUTPUT"`));
    assert.match(text, /\n {4}needs: changes\n {4}if: needs\.changes\.outputs\.needed == 'true'\n/);
  });

  test(`${part}.yml: the closing job always reports, green only when the checks passed or weren't needed`, () => {
    assert.match(job, new RegExp(`\\n {4}name: ${part} ok\\n`));
    assert.match(job, /\n {4}needs: \[changes, (?:check|extension)\]\n {4}if: always\(\)\n/);
    const script = /\n {8}run: \|\n((?: {10}.*\n?)+)/.exec(job)[1];
    const results = ['success', 'failure', 'cancelled', 'skipped'];
    const green = [];
    for (const CHANGES of results) {
      for (const NEEDED of ['true', 'false', '']) {
        for (const CHECKS of results) {
          const r = spawnSync('bash', ['-e', '-c', script], { env: { ...process.env, CHANGES, NEEDED, CHECKS } });
          if (r.status === 0) green.push(`${CHANGES}/${NEEDED}/${CHECKS}`);
        }
      }
    }
    assert.deepEqual(green, ['success/true/success', 'success/false/skipped']);
  });
}
