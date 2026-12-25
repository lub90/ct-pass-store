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
  const options = { cwd: repo, env: { ...env, GITHUB_EVENT_NAME: event }, encoding: 'utf8' };
  const r = spawnSync(process.execPath, [SCRIPT, ...args], options);
  return { code: r.status, out: r.stdout, err: r.stderr };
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
    assert.deepEqual(run(pullRequest(t, change)), { code: 0, out: `needed=${needed}\n`, err: '' });
  });
}

test('what only the base branch changed does not count', (t) => {
  const repo = pullRequest(t, { 'other.md': 'p' }, { base: { 'part/a/b.txt': 'base' } });
  assert.deepEqual(run(repo), { code: 0, out: 'needed=false\n', err: '' });
});

test('every other event needs the checks: its trigger has decided already', (t) => {
  const repo = pullRequest(t, { 'other.md': 'p' });
  for (const event of ['push', 'schedule', 'workflow_dispatch', '']) {
    assert.deepEqual(run(repo, event), { code: 0, out: 'needed=true\n', err: '' }, event);
  }
});

// Anything unclear must stop the workflow with a red check, never skip the checks.
const entries = (...lines) => `on:\n  push:\n    paths:\n${lines.join('\n')}\n  pull_request:\n`;
const failsWith = (r, message) => {
  assert.equal(r.code, 1);
  assert.equal(r.out, '');
  assert.match(r.err, message);
};

for (const [name, workflow, message] of [
  ['no paths under push', 'on:\n  push:\n  pull_request:\n', /no paths under push/],
  ['only paths of another trigger', "on:\n  pull_request:\n    paths:\n      - 'part/**'\n", /no paths under push/],
  ['an empty list', entries('      # nothing'), /no paths under push/],
  ['an unquoted entry', entries("      - 'other/**'", '      - part/**'), /unsupported entry/],
  ['an entry with other indentation', entries("      - 'other/**'", "        - 'part/**'"), /unsupported entry/],
  // Patterns that mean something else to GitHub than to git, or that git doesn't know.
  ...['!part/**', '**.txt', '**/b.txt', 'part/*', 'part/a/bb?.txt', 'part/a/b+.txt', 'part/[a]/**', ''].map((pattern) => [
    `the pattern "${pattern}"`,
    entries("      - 'other/**'", `      - '${pattern}'`),
    /unsupported entry/,
  ]),
]) {
  test(`fails on ${name}`, (t) => {
    failsWith(run(pullRequest(t, { 'part/a/b.txt': 'changed' }, { workflow })), message);
  });
}

for (const [name, line] of [
  ['a blank line', ''],
  ['a comment with less indentation', '    # comment'],
  ['a comment without indentation', '# comment'],
]) {
  test(`${name} does not end the list`, (t) => {
    const workflow = entries("      - 'other/**'", line, "      - 'part/**'");
    assert.equal(run(pullRequest(t, { 'part/a/b.txt': 'changed' }, { workflow })).out, 'needed=true\n');
  });
}

test('fails when the workflow file is missing or not named', (t) => {
  const repo = pullRequest(t, { 'other.md': 'p' });
  failsWith(run(repo, 'pull_request', ['missing.yml']), /ENOENT/);
  failsWith(run(repo, 'pull_request', []), /usage/);
});

test('fails when HEAD is no merge commit', (t) => {
  const repo = pullRequest(t, { 'other.md': 'p' });
  git(repo, 'checkout', '-q', 'topic');
  failsWith(run(repo), /not a merge commit/);
});

test('fails when git cannot compare', (t) => {
  const repo = pullRequest(t, { 'other.md': 'p' });
  const tree = git(repo, 'rev-parse', 'HEAD^1^{tree}').trim();
  rmSync(join(repo, '.git/objects', tree.slice(0, 2), tree.slice(2)), { force: true });
  failsWith(run(repo), /git diff failed/);
});

// The workflows themselves: without these properties a required check never reports, or reports green for a failure.
for (const { part, checks, needed, advisory } of [
  {
    part: 'backend',
    checks: 'check',
    needed: ['backend/src/Kernel.php', 'shared/x.json', '.github/workflows/backend.yml', 'scripts/ci-needed.mjs'],
    advisory: ['${{ matrix.advisory }}'],
  },
  {
    part: 'extension',
    checks: 'extension',
    needed: [
      'extension/src/main.ts',
      'shared/x.json',
      'backend/docs/problems.md',
      'backend/docs/operations.md',
      'backend/src/Infrastructure/Crypto/RsaPublicKey.php',
      'backend/src/Application/Exception/ConfigurationException.php',
      'backend/composer.json',
      'backend/composer.lock',
      '.github/workflows/extension.yml',
      'scripts/ci-needed.mjs',
    ],
    advisory: [],
  },
]) {
  const text = readFileSync(join(HERE, `../.github/workflows/${part}.yml`), 'utf8');
  const job = (name) => new RegExp(`\n  ${name}:\n((?: {4}.*\n|\n| {2}#.*\n)+)`).exec(text)[1];

  test(`${part}.yml starts on every pull request, also when its base branch changes`, () => {
    assert.match(text, /\n {2}pull_request:\n {4}types: \[opened, synchronize, reopened, edited\]\n(?! {4})/);
  });

  for (const path of needed) {
    test(`${part}.yml: a pull request that changes ${path} needs the checks`, (t) => {
      assert.equal(run(pullRequest(t, { [path]: 'changed' }, { workflow: text })).out, 'needed=true\n');
    });
  }

  test(`${part}.yml: a pull request that changes only the README does not need the checks`, (t) => {
    assert.equal(run(pullRequest(t, { 'README.md': 'changed' }, { workflow: text })).out, 'needed=false\n');
  });

  test(`${part}.yml: the checks follow the answer of ci-needed.mjs`, () => {
    const changes = job('changes');
    assert.match(changes, /\n {4}outputs:\n {6}needed: \$\{\{ steps\.needed\.outputs\.needed \}\}\n/);
    assert.match(changes, /\n {10}fetch-depth: 2\n/);
    const step = `\n        id: needed\n        run: node scripts/ci-needed.mjs .github/workflows/${part}.yml >> "$GITHUB_OUTPUT"\n`;
    assert.ok(changes.includes(step));
    assert.doesNotMatch(changes, /\bif:/);
    assert.match(job(checks), /^ {4}(?:name: .*\n {4})?needs: changes\n {4}if: needs\.changes\.outputs\.needed == 'true'\n/);
  });

  test(`${part}.yml: only an advisory run may fail without failing its job`, () => {
    assert.deepEqual([...text.matchAll(/continue-on-error: (.*)/g)].map((m) => m[1]), advisory);
    if (advisory.length === 0) return;
    assert.match(text, /\n {8}advisory: \[false\]\n {8}include:\n/); // the supported PHP versions
    assert.ok([...text.matchAll(/advisory: true/g)].length <= 1); // at most the next one
  });

  test(`${part}.yml: the closing job always reports, green only when the checks passed or weren't needed`, () => {
    const closing = job(`${part}-ok`);
    assert.ok(closing.startsWith(`    name: ${part} ok\n    needs: [changes, ${checks}]\n    if: always()\n`));
    const env = `
        env:
          CHANGES: \${{ needs.changes.result }}
          NEEDED: \${{ needs.changes.outputs.needed }}
          CHECKS: \${{ needs.${checks}.result }}
        run: |
`;
    assert.ok(closing.includes(env));
    const script = /\n {8}run: \|\n((?: {10}.*\n?)+)/.exec(closing)[1];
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
