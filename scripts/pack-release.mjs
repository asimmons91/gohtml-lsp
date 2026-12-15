#!/usr/bin/env node
// Packs the seven release tarballs plus checksums, SBOM, notices, and release notes.
// Prerequisites: built server/protocol and all six platform helper binaries.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  ROOT,
  SERVER_PACKAGE_DIR,
  TARGETS,
  assertManifests,
  expectedReleaseAssets,
  formatChecksumManifest,
  platformPackageDir,
  sha256File,
} from './release-lib.mjs';

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const npmShell = process.platform === 'win32';
const distDir = path.join(ROOT, 'dist');
const version = assertManifests();
const assets = expectedReleaseAssets(version);

function runNode(script, args = []) {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', script), ...args], {
    cwd: ROOT,
    stdio: 'inherit',
  });
}

function pack(cwd, expectedName) {
  const output = execFileSync(npm, ['pack', '--pack-destination', distDir], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: npmShell,
  }).trim();
  const lines = output.split(/\r?\n/).filter(Boolean);
  const actualName = lines[lines.length - 1];
  if (actualName !== expectedName) {
    throw new Error(`unexpected npm pack output for ${path.relative(ROOT, cwd)}: expected ${expectedName}, got ${actualName}\n${output}`);
  }
  const file = path.join(distDir, actualName);
  if (!fs.existsSync(file)) throw new Error(`expected tarball missing after npm pack: ${file}`);
  return file;
}

try {
  fs.rmSync(distDir, { recursive: true, force: true });
  fs.mkdirSync(distDir, { recursive: true });

  // The release server tarball must be platform-neutral; remove any host-preview binary.
  const previewBin = path.join(SERVER_PACKAGE_DIR, 'bin');
  if (fs.existsSync(previewBin)) fs.rmSync(previewBin, { recursive: true, force: true });

  const packed = [];
  // Pack the server workspace explicitly so the tarball is independent of host state.
  const serverOutput = execFileSync(npm, ['pack', '--workspace', '@gohtml/language-server', '--pack-destination', distDir], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: npmShell,
  }).trim();
  const serverLines = serverOutput.split(/\r?\n/).filter(Boolean);
  const serverName = serverLines[serverLines.length - 1];
  if (serverName !== assets.serverTarball) {
    throw new Error(`unexpected server tarball name: expected ${assets.serverTarball}, got ${serverName}`);
  }
  packed.push(serverName);

  for (const target of TARGETS) {
    const pkgDir = platformPackageDir(target.label);
    const exe = path.join(pkgDir, 'bin', target.exe);
    if (!fs.existsSync(exe) || fs.statSync(exe).size === 0) {
      throw new Error(`missing helper binary for ${target.label}: ${exe}; run build-platform-packages.mjs --all first`);
    }
    packed.push(path.basename(pack(pkgDir, `gohtml-helper-${target.label}-${version}.tgz`)));
  }

  for (const expected of assets.tarballs) {
    if (!packed.includes(expected)) throw new Error(`missing expected tarball ${expected}`);
  }

  runNode('generate-notices.mjs', ['--check']);
  fs.copyFileSync(path.join(ROOT, 'THIRD_PARTY_NOTICES.md'), path.join(distDir, assets.notices));
  runNode('generate-sbom.mjs', ['--version', version, '--out', path.join(distDir, assets.sbom)]);
  runNode('generate-release-notes.mjs', ['--version', version, '--out', path.join(distDir, assets.releaseNotes)]);

  const checksumEntries = assets.checksummed.map((name) => ({
    name,
    hash: sha256File(path.join(distDir, name)),
  }));
  fs.writeFileSync(path.join(distDir, assets.checksums), formatChecksumManifest(checksumEntries), 'utf8');

  console.log(`Packed release ${version} in ${path.relative(process.cwd(), distDir)}:`);
  for (const name of [...assets.uploadable, assets.releaseNotes]) {
    console.log(`- ${name}`);
  }
} finally {
  try {
    execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'clean-platform-packages.mjs')], { cwd: ROOT, stdio: 'pipe' });
  } catch {
    // best-effort cleanup
  }
  const previewBin = path.join(SERVER_PACKAGE_DIR, 'bin');
  if (fs.existsSync(previewBin)) fs.rmSync(previewBin, { recursive: true, force: true });
}
