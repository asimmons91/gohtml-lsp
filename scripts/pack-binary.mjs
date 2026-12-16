#!/usr/bin/env node
// Builds V1.1 standalone executable(s) embedding stock Node 26, server assets,
// the matching Go helper, and the Neovim plugin. Also finalizes release metadata.
// Usage:
//   node --no-warnings scripts/pack-binary.mjs --target linux-x64
//   node --no-warnings scripts/pack-binary.mjs --all
//   node --no-warnings scripts/pack-binary.mjs --finalize-only
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import { zipFiles } from 'node:zlib';
import {
  ROOT,
  SERVER_PACKAGE_DIR,
  TARGETS,
  assertManifests,
  binaryExecutableName,
  expectedBinaryReleaseAssets,
  formatChecksumManifest,
  getReleaseVersion,
  sha256File,
} from './release-lib.mjs';
import { fetchNodeRuntime, PINNED_NODE_VERSION } from './node-runtime.mjs';
import { listZipEntries, readZipEntry } from './vsix-utils.mjs';
import { collectNpmRuntimePackages } from './release-inventory.mjs';
import { scanFileForSecrets } from './secret-scan.mjs';

const args = process.argv.slice(2);
const all = args.includes('--all');
const finalizeOnly = args.includes('--finalize-only');
const allowUnsignedDarwin = args.includes('--allow-unsigned-darwin');
const requestedTargets = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--target' && args[i + 1]) requestedTargets.push(args[++i]);
}
let unsignedDarwinBuilt = false;

const distDir = path.join(ROOT, 'dist');
const workRoot = path.join(ROOT, '.cache', 'pack-binary-work');

function walkFiles(dir, arcPrefix, entries) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const arc = `${arcPrefix}/${entry.name}`;
    if (entry.isDirectory()) walkFiles(full, arc, entries);
    else if (entry.isFile()) entries.push([full, arc]);
  }
}

function buildHelper(target, workDir) {
  const out = path.join(workDir, target.exe);
  execFileSync('go', ['build', '-trimpath', '-o', out, './cmd/gohtml-go-helper'], {
    cwd: path.join(ROOT, 'gohelper'),
    env: { ...process.env, GOOS: target.goos, GOARCH: target.goarch, CGO_ENABLED: '0' },
    stdio: 'pipe',
  });
  if (!fs.existsSync(out)) throw new Error(`helper build failed for ${target.label}`);
  return out;
}

function signDarwin(file, target) {
  if (target.platform !== 'darwin') return;
  if (process.platform !== 'darwin') {
    if (!allowUnsignedDarwin) {
      throw new Error(
        `cannot ad-hoc sign ${target.label} on ${process.platform}; build macOS targets natively on macOS or pass --allow-unsigned-darwin for a development-only unsigned build`,
      );
    }
    unsignedDarwinBuilt = true;
    console.warn(`[pack-binary] development-only unsigned build for ${target.label} on non-macOS host`);
    return;
  }
  execFileSync('codesign', ['--force', '--sign', '-', file], { stdio: 'pipe' });
}

function runtimeNodeModuleEntries(entries) {
  const seen = new Set();
  for (const pkg of collectNpmRuntimePackages()) {
    const key = pkg.packagePath;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const dir = path.join(ROOT, key);
    if (!fs.existsSync(dir)) throw new Error(`runtime dependency directory missing: ${key}`);
    walkFiles(dir, key, entries);
  }
}

async function createVfsArchive(target, helperPath, manifest, workDir) {
  const zipPath = path.join(workDir, 'assets.zip');
  const entries = [];
  entries.push([path.join(SERVER_PACKAGE_DIR, 'package.json'), 'package.json']);
  const manifestFile = path.join(workDir, 'asset-manifest.json');
  fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  entries.push([manifestFile, 'asset-manifest.json']);
  entries.push([path.join(ROOT, 'LICENSE'), 'LICENSE']);
  entries.push([path.join(ROOT, 'THIRD_PARTY_NOTICES.md'), 'THIRD_PARTY_NOTICES.md']);
  entries.push([helperPath, `helper/${target.exe}`]);
  walkFiles(path.join(ROOT, 'packages', 'nvim'), 'plugin', entries);
  runtimeNodeModuleEntries(entries);
  scanFileForSecrets(path.join(SERVER_PACKAGE_DIR, 'dist', 'cli.js'), 'packages/language-server/dist/cli.js');
  for (const [sourcePath, archivePath] of entries) scanFileForSecrets(sourcePath, archivePath);
  await pipeline(zipFiles(entries), createWriteStream(zipPath));
  return zipPath;
}

export async function buildBinaryTarget(label) {
  const target = TARGETS.find((candidate) => candidate.label === label);
  if (!target) throw new Error(`unsupported target label: ${label}`);
  if (process.version !== `v${PINNED_NODE_VERSION}`) {
    throw new Error(`building SEA executables requires Node v${PINNED_NODE_VERSION}; running ${process.version}`);
  }
  const version = assertManifests();
  const assetName = binaryExecutableName(version, target);
  const workDir = path.join(workRoot, label);
  fs.rmSync(workDir, { recursive: true, force: true });
  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(distDir, { recursive: true });
  try {
    const runtime = await fetchNodeRuntime(label);
    const helperPath = buildHelper(target, workDir);
    signDarwin(helperPath, target);
    const typescriptVersion = JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules', 'typescript', 'package.json'), 'utf8')).version;
    const manifest = {
      version,
      target: label,
      nodeVersion: runtime.version,
      nodeBinarySha256: runtime.binarySha256,
      helperSha256: sha256File(helperPath),
      helperName: target.exe,
      typescriptVersion,
    };
    const zipPath = await createVfsArchive(target, helperPath, manifest, workDir);
    const output = path.join(distDir, assetName);
    fs.rmSync(output, { force: true });
    const seaConfig = {
      main: path.join(SERVER_PACKAGE_DIR, 'dist', 'cli.js'),
      mainFormat: 'module',
      executable: runtime.binaryPath,
      output,
      disableExperimentalSEAWarning: true,
      useVfs: true,
      vfsArchive: zipPath,
    };
    const configPath = path.join(workDir, 'sea-config.json');
    fs.writeFileSync(configPath, `${JSON.stringify(seaConfig, null, 2)}\n`, 'utf8');
    execFileSync(process.execPath, ['--build-sea', configPath], { cwd: ROOT, stdio: 'pipe' });
    if (!fs.existsSync(output)) throw new Error(`SEA build did not produce ${output}`);
    if (target.platform !== 'win32') fs.chmodSync(output, 0o755);
    signDarwin(output, target);
    const result = {
      target: label,
      asset: assetName,
      path: output,
      sizeBytes: fs.statSync(output).size,
      version,
      nodeVersion: PINNED_NODE_VERSION,
    };
    console.log(JSON.stringify(result));
    return result;
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

export function finalizeBinaryRelease(options = {}) {
  const version = assertManifests();
  const assets = expectedBinaryReleaseAssets(version);
  for (const executable of assets.executables) {
    const file = path.join(distDir, executable);
    if (!fs.existsSync(file)) throw new Error(`missing built executable: ${executable}`);
  }
  for (const vsix of assets.vsixs) {
    const file = path.join(distDir, vsix);
    if (!fs.existsSync(file)) throw new Error(`missing built VSIX: ${vsix}; run pack:vscode first`);
    const target = TARGETS.find((candidate) => vsix === `gohtml-lsp-${version}-vscode-${candidate.label}.vsix`);
    if (!target) throw new Error(`unexpected VSIX asset name: ${vsix}`);
    const entries = listZipEntries(file);
    const buildEntry = entries.find((entry) => entry.name === 'extension/resources/build-manifest.json');
    if (!buildEntry) throw new Error(`${vsix}: missing extension/resources/build-manifest.json`);
    const buildManifest = JSON.parse(readZipEntry(file, buildEntry).toString('utf8'));
    if (buildManifest.version !== version || buildManifest.target !== target.label) {
      throw new Error(`${vsix}: build manifest version/target mismatch`);
    }
    if (buildManifest.unsignedDarwin && !options.allowUnsignedDarwin) {
      throw new Error(`${vsix}: unsigned Darwin development artifact is not publishable`);
    }
    const executableName = target.platform === 'win32' ? 'gohtml-lsp.exe' : 'gohtml-lsp';
    const executableEntry = entries.find((entry) => entry.name === `extension/resources/bin/${target.label}/${executableName}`);
    if (!executableEntry) throw new Error(`${vsix}: missing embedded target executable`);
    const embeddedHash = crypto.createHash('sha256').update(readZipEntry(file, executableEntry)).digest('hex');
    if (embeddedHash !== buildManifest.executableSha256) throw new Error(`${vsix}: embedded executable hash mismatch`);
    const canonical = path.join(distDir, binaryExecutableName(version, target));
    if (sha256File(canonical) !== embeddedHash) throw new Error(`${vsix}: embedded executable does not match canonical ${path.basename(canonical)}`);
  }
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'generate-notices.mjs'), '--check'], { cwd: ROOT, stdio: 'inherit' });
  fs.copyFileSync(path.join(ROOT, 'THIRD_PARTY_NOTICES.md'), path.join(distDir, assets.notices));
  execFileSync(
    process.execPath,
    [path.join(ROOT, 'scripts', 'generate-sbom.mjs'), '--version', version, '--out', path.join(distDir, assets.sbom)],
    { cwd: ROOT, stdio: 'inherit' },
  );
  execFileSync(
    process.execPath,
    [path.join(ROOT, 'scripts', 'generate-release-notes.mjs'), '--version', version, '--out', path.join(distDir, assets.releaseNotes)],
    { cwd: ROOT, stdio: 'inherit' },
  );
  const checksums = assets.checksummed.map((name) => ({
    name,
    hash: sha256File(path.join(distDir, name)),
  }));
  fs.writeFileSync(path.join(distDir, assets.checksums), formatChecksumManifest(checksums), 'utf8');
  console.log(`Finalized binary release ${version}: ${assets.executables.length} executables + ${assets.vsixs.length} VSIXs + metadata in ${path.relative(process.cwd(), distDir)}`);
}

async function main() {
  const targets = all ? TARGETS.map((target) => target.label) : requestedTargets;
  if (finalizeOnly) {
    finalizeBinaryRelease({ allowUnsignedDarwin });
    return;
  }
  if (targets.length === 0) {
    targets.push(`${process.platform}-${process.arch}`);
  }
  for (const label of targets) {
    await buildBinaryTarget(label);
  }
  const version = getReleaseVersion();
  const assets = expectedBinaryReleaseAssets(version);
  if (unsignedDarwinBuilt) {
    console.warn('[pack-binary] skipping release metadata finalization because unsigned Darwin development artifacts were built');
    return;
  }
  if (targets.length === TARGETS.length && [...assets.executables, ...assets.vsixs].every((name) => fs.existsSync(path.join(distDir, name)))) {
    finalizeBinaryRelease();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.stack ?? error.message : String(error));
    process.exit(1);
  });
}
