#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { ROOT } from './release-lib.mjs';

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const npmShell = process.platform === 'win32';
execFileSync(npm, ['audit', '--omit=dev', '--audit-level=high'], {
  cwd: ROOT,
  stdio: 'inherit',
  shell: npmShell,
});
execFileSync('go', ['-C', path.join(ROOT, 'gohelper'), 'mod', 'verify'], {
  cwd: ROOT,
  stdio: 'inherit',
});
console.log('security check passed: npm runtime audit clean and Go module cache verified');
