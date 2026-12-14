#!/usr/bin/env node
// Builds the local developer-preview tarball with the host platform's helper.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverDir = path.join(root, 'packages', 'language-server');
const helperSrc = path.join(root, 'gohelper', 'bin', 'gohtml-go-helper');
const platformDir = `${process.platform}-${process.arch}`;
const binDir = path.join(serverDir, 'bin', platformDir);
const helperDst = path.join(binDir, process.platform === 'win32' ? 'gohtml-go-helper.exe' : 'gohtml-go-helper');
const packDir = path.join(root, 'dist');

if (!fs.existsSync(helperSrc)) {
  throw new Error(`helper binary missing: ${helperSrc}. Run npm run build:helper first.`);
}
fs.mkdirSync(binDir, { recursive: true });
fs.copyFileSync(helperSrc, helperDst);
fs.chmodSync(helperDst, 0o755);
fs.mkdirSync(packDir, { recursive: true });
// Remove stale tarballs so the newest one is unambiguous.
for (const name of fs.readdirSync(packDir)) {
  if (name.startsWith('gohtml-language-server-') && name.endsWith('.tgz')) {
    fs.rmSync(path.join(packDir, name), { force: true });
  }
}

try {
  const output = execFileSync('npm', ['pack', '--workspace', '@gohtml/language-server', '--pack-destination', packDir], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  const lines = output.split(/\r?\n/).filter(Boolean);
  const tarballName = lines[lines.length - 1];
  const tarball = path.join(packDir, tarballName);
  if (!fs.existsSync(tarball)) throw new Error(`npm pack did not produce expected tarball: ${output}`);
  console.log(`Created ${path.relative(root, tarball)} (helper: ${platformDir})`);
} finally {
  // The copied helper is build output; keep the working tree clean after packing.
  fs.rmSync(binDir, { recursive: true, force: true });
  const binRoot = path.join(serverDir, 'bin');
  if (fs.existsSync(binRoot) && fs.readdirSync(binRoot).length === 0) fs.rmdirSync(binRoot);
}
