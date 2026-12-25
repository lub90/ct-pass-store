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

// Only literal paths and `folder/**`: other patterns mean something else to GitHub than to git.
const ENTRY = /^ {6}- '([\w./-]+(?:\/\*\*)?)'$/;

function pushPaths(file) {
  const [, rest] = readFileSync(file, 'utf8').split(/^ {2}push:\n {4}paths:\n/m);
  const paths = [];
  for (const line of (rest ?? '').split('\n')) {
    if (/^\s*(?:#|$)/.test(line)) continue; // blank or comment
    if (/^ {0,4}[\w-]+:/.test(line)) break; // the next key: the list is over
    const entry = ENTRY.exec(line);
    if (!entry) throw new Error(`unsupported entry in ${file}: ${line.trim()}`);
    paths.push(entry[1]);
  }
  if (paths.length === 0) throw new Error(`no paths under push: in ${file}`);
  return paths;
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
