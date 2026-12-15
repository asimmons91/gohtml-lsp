#!/usr/bin/env node
// Packages target-specific VS Code extension VSIXs from canonical standalone
// executables already built in dist/.
// Usage:
//   node --no-warnings scripts/pack-vscode.mjs --target linux-x64
//   node --no-warnings scripts/pack-vscode.mjs --all [--allow-unsigned-darwin]
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  EXTENSION_NAME,
  EXTENSION_PUBLISHER,
  ROOT,
  TARGETS,
  VSCODE_ENGINE,
  VSCODE_PACKAGE_DIR,
  assertManifests,
  binaryExecutableName,
  readJson,
  sha256File,
  toRepoRelative,
  vscodeVsixName,
} from './release-lib.mjs';
import { scanDirectoryForSecrets, scanFileForSecrets } from './secret-scan.mjs';

const args = process.argv.slice(2);
const all = args.includes('--all');
const allowUnsignedDarwin = args.includes('--allow-unsigned-darwin');
const requestedTargets = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--target' && args[i + 1]) requestedTargets.push(args[++i]);
}

const distDir = path.join(ROOT, 'dist');
const workRoot = path.join(ROOT, '.cache', 'pack-vscode-work');

function copyRecursive(sourceDir, destDir, label) {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
    const source = path.join(sourceDir, entry.name);
    const dest = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      fs.mkdirSync(dest, { recursive: true });
      copyRecursive(source, dest, `${label}/${entry.name}`);
    } else if (entry.isFile()) {
      fs.copyFileSync(source, dest);
    }
  }
}

function copyFile(source, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(source, dest);
}

function verifyDarwinExecutable(executable, targetLabel) {
  try {
    execFileSync('codesign', ['--verify', '--strict', executable], { stdio: 'pipe' });
  } catch (error) {
    throw new Error(`macOS ad-hoc signature verification failed for ${targetLabel}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function packageVscodeTarget(label) {
  const target = TARGETS.find((candidate) => candidate.label === label);
  if (!target) throw new Error(`unsupported target label: ${label}`);
  const version = assertManifests();
  const extensionManifest = readJson(path.join(VSCODE_PACKAGE_DIR, 'package.json'));
  const extensionEntry = path.join(VSCODE_PACKAGE_DIR, 'out', 'extension.js');
  if (!fs.existsSync(extensionEntry)) {
    throw new Error('missing packages/vscode/out/extension.js; run npm run build:vscode first');
  }
  const executableSource = path.join(distDir, binaryExecutableName(version, target));
  if (!fs.existsSync(executableSource)) {
    throw new Error(`missing canonical executable ${path.basename(executableSource)}; run pack-binary for ${label} first`);
  }
  if (!fs.statSync(executableSource).isFile()) {
    throw new Error(`canonical executable is not a file: ${executableSource}`);
  }
  let unsignedDarwin = false;
  if (target.platform === 'darwin') {
    if (allowUnsignedDarwin) {
      unsignedDarwin = true;
      console.warn(`[pack-vscode] development-only unsigned Darwin VSIX for ${label}; release gates reject unsigned artifacts`);
    } else if (process.platform !== 'darwin') {
      throw new Error(
        `cannot verify macOS ad-hoc signature for ${label} on ${process.platform}; build on macOS or pass --allow-unsigned-darwin for a development-only unsigned package`,
      );
    } else {
      verifyDarwinExecutable(executableSource, label);
    }
  }

  const executableSha256 = sha256File(executableSource);
  const executableSize = fs.statSync(executableSource).size;
  const workDir = path.join(workRoot, label);
  fs.rmSync(workDir, { recursive: true, force: true });
  fs.mkdirSync(workDir, { recursive: true });
  const output = path.join(distDir, vscodeVsixName(version, target));
  fs.mkdirSync(distDir, { recursive: true });

  try {
    copyFile(path.join(VSCODE_PACKAGE_DIR, 'package.json'), path.join(workDir, 'package.json'));
    copyFile(path.join(VSCODE_PACKAGE_DIR, 'README.md'), path.join(workDir, 'README.md'));
    copyFile(extensionEntry, path.join(workDir, 'out', 'extension.js'));
    copyFile(path.join(VSCODE_PACKAGE_DIR, 'language-configuration.json'), path.join(workDir, 'language-configuration.json'));
    copyRecursive(path.join(VSCODE_PACKAGE_DIR, 'syntaxes'), path.join(workDir, 'syntaxes'), 'syntaxes');
    copyRecursive(path.join(VSCODE_PACKAGE_DIR, 'schemas'), path.join(workDir, 'schemas'), 'schemas');
    copyFile(path.join(ROOT, 'LICENSE'), path.join(workDir, 'LICENSE'));
    copyFile(path.join(ROOT, 'THIRD_PARTY_NOTICES.md'), path.join(workDir, 'THIRD_PARTY_NOTICES.md'));

    const relativeExecutable = `resources/bin/${target.label}/${target.platform === 'win32' ? 'gohtml-lsp.exe' : 'gohtml-lsp'}`;
    const stagedExecutable = path.join(workDir, ...relativeExecutable.split('/'));
    copyFile(executableSource, stagedExecutable);
    if (target.platform !== 'win32') fs.chmodSync(stagedExecutable, 0o755);

    const buildManifest = {
      version,
      target: target.label,
      executable: relativeExecutable,
      executableSha256,
      executableSize,
      extensionVersion: extensionManifest.version,
      extensionPublisher: extensionManifest.publisher,
      extensionName: extensionManifest.name,
      vscodeEngine: extensionManifest.engines?.vscode,
      unsignedDarwin,
    };
    const buildManifestPath = path.join(workDir, 'resources', 'build-manifest.json');
    fs.mkdirSync(path.dirname(buildManifestPath), { recursive: true });
    fs.writeFileSync(buildManifestPath, `${JSON.stringify(buildManifest, null, 2)}\n`, 'utf8');

    scanDirectoryForSecrets(path.join(VSCODE_PACKAGE_DIR, 'src'), 'packages/vscode/src');
    for (const file of walkFiles(workDir)) {
      const options = file === stagedExecutable ? { skipPatterns: ['private key'] } : {};
      scanFileForSecrets(file, toRepoRelative(file), options);
    }

    const vsceBin = path.join(ROOT, 'node_modules', '@vscode', 'vsce', 'vsce');
    if (!fs.existsSync(vsceBin)) {
      throw new Error('missing @vscode/vsce; run npm ci');
    }
    execFileSync(
      process.execPath,
      [vsceBin, 'package', '--target', target.label, '--no-dependencies', '--out', output],
      { cwd: workDir, stdio: 'pipe' },
    );
    if (!fs.existsSync(output)) throw new Error(`vsce did not produce ${output}`);
    const result = {
      target: target.label,
      asset: vscodeVsixName(version, target),
      path: output,
      sizeBytes: fs.statSync(output).size,
      version,
      executableSha256,
      unsignedDarwin,
      extensionId: `${EXTENSION_PUBLISHER}.${EXTENSION_NAME}`,
      vscodeEngine: VSCODE_ENGINE,
    };
    console.log(JSON.stringify(result));
    return result;
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

function walkFiles(dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walkFiles(full));
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

async function main() {
  const targets = all ? TARGETS.map((target) => target.label) : requestedTargets;
  if (targets.length === 0) targets.push(`${process.platform}-${process.arch}`);
  for (const label of targets) packageVscodeTarget(label);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.stack ?? error.message : String(error));
    process.exit(1);
  });
}
