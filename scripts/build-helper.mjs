#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const exe = process.platform === 'win32' ? 'gohtml-go-helper.exe' : 'gohtml-go-helper';
const outDir = path.join(root, 'gohelper', 'bin');
fs.mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, exe);
execFileSync('go', ['build', '-o', out, './cmd/gohtml-go-helper'], { cwd: path.join(root, 'gohelper'), stdio: 'inherit' });
console.log(`built ${path.relative(root, out)}`);
