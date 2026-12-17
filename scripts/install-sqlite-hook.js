#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const git = spawnSync('git', ['rev-parse', '--git-path', 'hooks/pre-commit'], { encoding: 'utf8' });
if (git.error || git.status !== 0 || !git.stdout.trim()) {
  console.error('Cannot locate the Git pre-commit hook.');
  process.exitCode = 1;
} else {
  const hook = path.resolve(git.stdout.trim());
  const content = '#!/bin/sh\nroot=$(git rev-parse --show-toplevel) || exit 1\nnode "$root/scripts/check-sqlite-index.js" || exit $?\n';
  try {
    fs.writeFileSync(hook, content, { flag: 'wx', mode: 0o755 });
    console.log('SQLite pre-commit guard installed.');
  } catch (error) {
    console.error(error.code === 'EEXIST'
      ? 'A pre-commit hook already exists; preserve it and add the documented guard manually.'
      : `Could not install pre-commit hook (${error.code || error.name}).`);
    process.exitCode = 1;
  }
}
