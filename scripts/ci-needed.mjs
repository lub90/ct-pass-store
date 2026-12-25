#!/usr/bin/env node
// Decides in CI whether a workflow's checks are needed, so that the workflow can start on every pull request and its
// closing job can be a required check (a required check whose workflow never starts blocks the pull request).
//
//   node scripts/ci-needed.mjs <workflow file>
//
// Pull request: needed when it changes a file that matches the `paths:` list of the workflow's own `push:` trigger, so
// the list exists once. Expects the checkout GitHub makes for pull requests, the merge commit, with its parents
// (fetch-depth: 2). Every other event: needed, its trigger has decided already.
// Output: `needed=true` or `needed=false`. Anything unclear: exit 1 without output, never "not needed".
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

function pushPaths(file) {
  const block = /^ {2}push:\n {4}paths:\n((?: {6}.*\n)+)/m.exec(readFileSync(file, 'utf8'));
  if (!block) throw new Error(`no paths under push: in ${file}`);
  const lines = block[1].trimEnd().split('\n').filter((line) => !/^ *#/.test(line));
  return lines.map((line) => {
    const entry = /^ {6}- '([^'!][^']*)'$/.exec(line);
    if (!entry) throw new Error(`unsupported entry in ${file}: ${line.trim()}`);
    return entry[1];
  });
}

function changed(paths) {
  const git = (...args) => spawnSync('git', args, { stdio: ['ignore', 'ignore', 'inherit'] }).status;
  if (git('rev-parse', '--verify', '--quiet', 'HEAD^2') !== 0) throw new Error('HEAD is not a merge commit');
  const status = git('diff', '--quiet', 'HEAD^1', 'HEAD', '--', ...paths.map((path) => `:(top,glob)${path}`));
  if (status !== 0 && status !== 1) throw new Error('git diff failed');
  return status === 1;
}

try {
  const [file] = process.argv.slice(2);
  if (!file) throw new Error('usage: ci-needed.mjs <workflow file>');
  const needed = process.env.GITHUB_EVENT_NAME !== 'pull_request' || changed(pushPaths(file));
  process.stdout.write(`needed=${needed}\n`);
} catch (err) {
  process.stderr.write(`ci-needed: ${err.message}\n`);
  process.exitCode = 1;
}
