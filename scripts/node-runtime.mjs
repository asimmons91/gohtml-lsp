#!/usr/bin/env node
// Downloads and checksum-verifies official stock Node.js binaries for target packaging.
// Usage: node scripts/node-runtime.mjs --target linux-x64 [--print]
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, TARGETS, sha256File } from './release-lib.mjs';

const checksums = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'node-runtime-checksums.json'), 'utf8'));
export const PINNED_NODE_VERSION = checksums.version;

function targetInfo(label) {
  const target = TARGETS.find((candidate) => candidate.label === label);
  if (!target) throw new Error(`unsupported target label: ${label}`);
  const entry = checksums.targets[label];
  if (!entry) throw new Error(`no pinned Node runtime checksum for ${label}`);
  if (typeof entry.binarySha256 !== 'string' || !/^[0-9a-f]{64}$/.test(entry.binarySha256)) {
    throw new Error(`missing pinned Node binary checksum for ${label}`);
  }
  const nodePlatform = target.platform === 'win32' ? 'win' : target.platform;
  const archiveRoot = `node-v${checksums.version}-${nodePlatform}-${target.arch}`;
  const binaryInside = target.platform === 'win32' ? `${archiveRoot}/node.exe` : `${archiveRoot}/bin/node`;
  const binaryName = target.platform === 'win32' ? 'node.exe' : 'node';
  return { target, entry, archiveRoot, binaryInside, binaryName };
}

export function expectedNodeBinarySha256(label) {
  return targetInfo(label).entry.binarySha256;
}

export async function fetchNodeRuntime(label) {
  const { target, entry, archiveRoot, binaryInside, binaryName } = targetInfo(label);
  const cacheDir = path.join(ROOT, '.cache', 'node-runtime', `v${checksums.version}`);
  const archivePath = path.join(cacheDir, entry.archive);
  const extractDir = path.join(cacheDir, `extract-${label}`);
  const binaryDir = path.join(cacheDir, label);
  const binaryPath = path.join(binaryDir, binaryName);
  fs.mkdirSync(cacheDir, { recursive: true });

  if (fs.existsSync(archivePath)) {
    if (sha256File(archivePath) !== entry.sha256) fs.rmSync(archivePath, { force: true });
  }
  if (!fs.existsSync(archivePath)) {
    const url = `https://nodejs.org/dist/v${checksums.version}/${entry.archive}`;
    console.log(`[node-runtime] downloading ${url}`);
    const response = await fetch(url);
    if (!response.ok) throw new Error(`failed to download ${url}: HTTP ${response.status}`);
    const data = Buffer.from(await response.arrayBuffer());
    const actual = crypto.createHash('sha256').update(data).digest('hex');
    if (actual !== entry.sha256) {
      throw new Error(`Node archive checksum mismatch for ${entry.archive}: expected ${entry.sha256}, got ${actual}`);
    }
    const temp = `${archivePath}.tmp-${process.pid}`;
    fs.writeFileSync(temp, data);
    fs.renameSync(temp, archivePath);
  }
  if (sha256File(archivePath) !== entry.sha256) {
    throw new Error(`Node archive checksum mismatch for ${entry.archive}`);
  }

  const expectedBinarySha256 = entry.binarySha256;
  let binarySha256;
  if (fs.existsSync(binaryPath)) {
    binarySha256 = sha256File(binaryPath);
    if (binarySha256 !== expectedBinarySha256) {
      console.warn(`[node-runtime] cached Node binary checksum mismatch for ${label}; re-extracting verified archive`);
      fs.rmSync(binaryPath, { force: true });
      binarySha256 = undefined;
    }
  }
  if (!binarySha256) {
    fs.rmSync(extractDir, { recursive: true, force: true });
    fs.mkdirSync(extractDir, { recursive: true });
    if (entry.archive.endsWith('.zip') && process.platform !== 'win32') {
      execFileSync('unzip', ['-q', archivePath, '-d', extractDir], { stdio: 'pipe' });
    } else {
      execFileSync('tar', ['-xf', archivePath, '-C', extractDir], { stdio: 'pipe' });
    }
    const extracted = path.join(extractDir, binaryInside);
    if (!fs.existsSync(extracted)) throw new Error(`Node binary missing after extraction: ${extracted}`);
    const extractedSha256 = sha256File(extracted);
    if (extractedSha256 !== expectedBinarySha256) {
      throw new Error(`Node binary checksum mismatch for ${label}: expected ${expectedBinarySha256}, got ${extractedSha256}`);
    }
    fs.mkdirSync(binaryDir, { recursive: true });
    const tempBinary = `${binaryPath}.tmp-${process.pid}`;
    fs.copyFileSync(extracted, tempBinary);
    if (target.platform !== 'win32') fs.chmodSync(tempBinary, 0o755);
    if (sha256File(tempBinary) !== expectedBinarySha256) {
      fs.rmSync(tempBinary, { force: true });
      throw new Error(`cached Node binary verification failed for ${label}`);
    }
    fs.renameSync(tempBinary, binaryPath);
    fs.rmSync(extractDir, { recursive: true, force: true });
    binarySha256 = expectedBinarySha256;
  }
  if (binarySha256 !== expectedBinarySha256) {
    throw new Error(`Node binary checksum mismatch for ${label}: expected ${expectedBinarySha256}, got ${binarySha256}`);
  }
  if (process.platform === target.platform && process.arch === target.arch) {
    const versionOutput = execFileSync(binaryPath, ['--version'], { encoding: 'utf8' }).trim();
    if (versionOutput !== `v${checksums.version}`) {
      throw new Error(`unexpected embedded Node version for ${label}: ${versionOutput}`);
    }
  }
  return {
    target: label,
    version: checksums.version,
    archive: entry.archive,
    archiveSha256: entry.sha256,
    binaryPath,
    binaryName,
    binarySha256,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const targetIndex = args.indexOf('--target');
  const label = targetIndex >= 0 ? args[targetIndex + 1] : `${process.platform}-${process.arch}`;
  if (!label) {
    console.error('usage: node scripts/node-runtime.mjs --target <label>');
    process.exit(1);
  }
  const result = await fetchNodeRuntime(label);
  console.log(JSON.stringify(result));
}
