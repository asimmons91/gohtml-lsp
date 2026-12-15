#!/usr/bin/env node
// Builds the local developer-preview tarball plus the host optional platform
// helper package.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverDir = path.join(root, 'packages', 'language-server');
const helperSrc = path.join(root, 'gohelper', 'bin', process.platform === 'win32' ? 'gohtml-go-helper.exe' : 'gohtml-go-helper');
const platformLabel = `${process.platform}-${process.arch}`;
const binDir = path.join(serverDir, 'bin', platformLabel);
const helperDst = path.join(binDir, process.platform === 'win32' ? 'gohtml-go-helper.exe' : 'gohtml-go-helper');
const platformPkgDir = path.join(root, 'packages', `platform-${platformLabel}`);
const packDir = path.join(root, 'dist');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const npmShell = process.platform === 'win32';

if (!fs.existsSync(helperSrc)) {
  throw new Error(`helper binary missing: ${helperSrc}. Run npm run build:helper first.`);
}
fs.mkdirSync(binDir, { recursive: true });
fs.copyFileSync(helperSrc, helperDst);
fs.chmodSync(helperDst, 0o755);
execFileSync(process.execPath, [path.join(root, 'scripts', 'build-platform-packages.mjs')], { cwd: root, stdio: 'pipe' });
fs.mkdirSync(packDir, { recursive: true });
for (const name of fs.readdirSync(packDir)) {
  if ((name.startsWith('gohtml-language-server-') || name.startsWith('gohtml-helper-')) && name.endsWith('.tgz')) {
    fs.rmSync(path.join(packDir, name), { force: true });
  }
}

const stagedLicense = path.join(serverDir, 'LICENSE');
const licenseExisted = fs.existsSync(stagedLicense);
const rootLicense = path.join(root, 'LICENSE');

try {
  // Keep one source LICENSE in the repository while ensuring npm pack ships it in the preview tarball.
  if (!licenseExisted) fs.copyFileSync(rootLicense, stagedLicense);
  const output = execFileSync(npm, ['pack', '--workspace', '@gohtml/language-server', '--pack-destination', packDir], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: npmShell,
  }).trim();
  const lines = output.split(/\r?\n/).filter(Boolean);
  const tarballName = lines[lines.length - 1];
  const tarball = path.join(packDir, tarballName);
  if (!fs.existsSync(tarball)) throw new Error(`npm pack did not produce expected tarball: ${output}`);
  if (fs.existsSync(platformPkgDir)) {
    const platformOut = execFileSync(npm, ['pack', '--pack-destination', packDir], {
      cwd: platformPkgDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: npmShell,
    }).trim();
    const pLines = platformOut.split(/\r?\n/).filter(Boolean);
    const pTarball = path.join(packDir, pLines[pLines.length - 1]);
    if (!fs.existsSync(pTarball)) throw new Error(`npm pack did not produce platform tarball: ${platformOut}`);
  }
  console.log(`Created ${path.relative(root, tarball)} (helper: ${platformLabel})`);
} finally {
  if (!licenseExisted) fs.rmSync(stagedLicense, { force: true });
  fs.rmSync(binDir, { recursive: true, force: true });
  const binRoot = path.join(serverDir, 'bin');
  if (fs.existsSync(binRoot) && fs.readdirSync(binRoot).length === 0) fs.rmdirSync(binRoot);
  execFileSync(process.execPath, [path.join(root, 'scripts', 'clean-platform-packages.mjs')], { cwd: root, stdio: 'pipe' });
}
