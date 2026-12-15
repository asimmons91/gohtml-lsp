import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { CompletionItem, Hover, Position } from 'vscode-languageserver-protocol';
import { LspTestClient } from '../packages/language-server/test/helpers/lspClient';
import {
  ROOT,
  TARGETS,
  assertManifests,
  expectedReleaseAssets,
  normalizeNewlines,
  validateHelperPackage,
  validateServerPackage,
  verifyChecksumManifest,
} from './release-lib.mjs';
import { checkLicenseInventory, collectReleaseInventory } from './release-inventory.mjs';
import { generateNotices } from './generate-notices.mjs';
import { validateSbom } from './generate-sbom.mjs';
import { validateReleaseNotes } from './generate-release-notes.mjs';

const skipNeovim = process.argv.includes('--skip-neovim');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const npmShell = process.platform === 'win32';
const distDir = path.join(ROOT, 'dist');

function ensure(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function posAtEnd(text: string, needle: string, extra?: number): Position {
  const idx = text.indexOf(needle);
  if (idx < 0) throw new Error(`needle not found: ${needle}`);
  const offset = idx + (extra ?? needle.length);
  const lines = text.slice(0, offset).split('\n');
  return { line: lines.length - 1, character: lines[lines.length - 1].length };
}

function listFilesRecursive(dir: string, prefix = ''): string[] {
  const entries: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      entries.push(...listFilesRecursive(path.join(dir, entry.name), relative));
    } else {
      entries.push(relative);
    }
  }
  return entries;
}

function writeProject(dir: string, options: { completionFile?: boolean } = {}): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'go.mod'), 'module example.com/releaseverify\n\ngo 1.25.0\n');
  const parseFiles = options.completionFile ? '"page.gotmpl", "completion.gotmpl"' : '"page.gotmpl"';
  fs.writeFileSync(
    path.join(dir, 'main.go'),
    `package main

import (
\t"html/template"
\t"os"
)

type User struct {
\tName  string
\tEmail string
}

type PageData struct {
\tUser User
}

func main() {
\ttmpl := template.Must(template.ParseFiles(${parseFiles}))
\t_ = tmpl.ExecuteTemplate(os.Stdout, "page.gotmpl", PageData{User: User{Name: "Ada", Email: "ada@example.com"}})
}
`,
  );
  fs.writeFileSync(path.join(dir, 'page.gotmpl'), '<h1>{{.User.Name}}</h1>\n<p>{{.User.Email}}</p>\n');
  if (options.completionFile) {
    fs.writeFileSync(path.join(dir, 'completion.gotmpl'), '<p>{{.User.}}</p>\n');
  }
}

async function verifyLspSmoke(
  installedCli: string,
  projectDir: string,
  version: string,
  helperOverride = '',
): Promise<void> {
  writeProject(projectDir);
  const page = path.join(projectDir, 'page.gotmpl');
  const uri = pathToFileURL(page).href;
  const text = fs.readFileSync(page, 'utf8');
  const env = { ...process.env, GOHTML_HELPER_BIN: helperOverride };
  const client = new LspTestClient({
    serverEntry: installedCli,
    cwd: projectDir,
    env,
  });
  try {
    await client.start(projectDir);
    client.didOpen(uri, 'gotmpl', text);
    const pos = posAtEnd(text, '{{.User.Email}}', '{{.User.'.length);
    let items: CompletionItem[] = [];
    const deadline = Date.now() + 15_000;
    while (!items.some((item) => item.label === 'Email') && Date.now() < deadline) {
      items = await client.completion(uri, pos, 5000);
      if (!items.some((item) => item.label === 'Email')) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(items.some((item) => item.label === 'Email'), `release LSP completion missing Email: ${JSON.stringify(items.map((item) => item.label))}`);
    const hoverPos = posAtEnd(text, '{{.User.Email}}', '{{.User.Email'.length);
    const hover: Hover | null = await client.hover(uri, hoverPos, 5000);
    const hoverText = typeof hover?.contents === 'string' ? hover.contents : (hover?.contents as any)?.value ?? JSON.stringify(hover?.contents ?? '');
    assert.match(hoverText, /Email/);
    const def = await client.request<any[]>('textDocument/definition', { textDocument: { uri }, position: hoverPos }, 5000);
    assert.ok(Array.isArray(def) && def.length > 0, 'release LSP definition missing');
    assert.match(String(def[0].targetUri ?? def[0].uri ?? ''), /main\.go$/);
    const diagnostics = await client.diagnostic(uri, 10_000);
    assert.deepEqual(diagnostics, [], `release LSP reported unexpected diagnostics: ${JSON.stringify(diagnostics)}`);
  } finally {
    await client.dispose();
  }
  const cliVersion = execFileSync(process.execPath, [installedCli, '--version'], { cwd: projectDir, encoding: 'utf8' }).trim();
  assert.equal(cliVersion, `gohtml-lsp ${version}`);
}

async function verifyDegradedHtmlCss(installedCli: string, tempRoot: string): Promise<void> {
  const fixtureDir = path.join(ROOT, 'fixtures', 'phase1');
  const page = path.join(fixtureDir, 'page.gotmpl');
  const uri = pathToFileURL(page).href;
  const text = fs.readFileSync(page, 'utf8');
  const lines = text.split('\n');
  const styleLine = lines.findIndex((line) => line.includes('.card {'));
  assert.ok(styleLine >= 0, 'fixture CSS rule not found');
  const position = { line: styleLine + 2, character: 0 };
  const client = new LspTestClient({
    serverEntry: installedCli,
    cwd: fixtureDir,
    env: { ...process.env, GOHTML_HELPER_BIN: '' },
  });
  try {
    await client.start(fixtureDir);
    client.didOpen(uri, 'gotmpl', text);
    let labels: string[] = [];
    const deadline = Date.now() + 15_000;
    while (!labels.includes('color') && Date.now() < deadline) {
      const items = await client.completion(uri, position, 5000);
      labels = items.map((item) => item.label);
      if (!labels.includes('color')) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(labels.includes('color'), `degraded server missing CSS completion: ${JSON.stringify(labels.slice(0, 20))}`);
  } finally {
    await client.dispose();
  }
}

function runNeovimSmoke(
  installedCli: string,
  tempRoot: string,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const projectDir = path.join(tempRoot, 'release-nvim-project');
    writeProject(projectDir, { completionFile: true });
    const resultFile = path.join(tempRoot, 'release-neovim-result.json');
    const luaScript = path.join(ROOT, 'packages', 'language-server', 'test', 'neovim', 'release_smoke.lua');
    const env = { ...process.env };
    delete env.GOHTML_HELPER_BIN;
    delete env.GOHTML_LSP_SERVER;
    Object.assign(env, {
      GOHTML_NODE: process.execPath,
      GOHTML_SERVER_ENTRY: installedCli,
      GOHTML_PROJECT_DIR: projectDir,
      GOHTML_RUNTIME: path.join(ROOT, 'packages', 'nvim'),
      GOHTML_RESULT_FILE: resultFile,
    });
    const child = spawn('nvim', ['--headless', '-u', 'NONE', '-n', '-l', luaScript], {
      cwd: ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
      if (process.env.GOHTML_LSP_TEST_VERBOSE) process.stderr.write(`[release-neovim] ${chunk}`);
    });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`release Neovim smoke timed out\nstdout:\n${stdout}\nstderr:\n${stderr}`));
    }, 120_000);
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`release Neovim smoke failed with code ${code}\nstdout:\n${stdout}\nstderr:\n${stderr}`));
        return;
      }
      try {
        const summary = JSON.parse(fs.readFileSync(resultFile, 'utf8')) as Record<string, unknown>;
        resolve(summary);
      } catch (error) {
        reject(new Error(`release Neovim smoke produced no valid result: ${String(error)}\nstdout:\n${stdout}\nstderr:\n${stderr}`));
      }
    });
  });
}

async function main(): Promise<void> {
  const version = assertManifests();
  const assets = expectedReleaseAssets(version);
  const summary: Record<string, unknown> = { version };

  for (const name of [...assets.uploadable, assets.releaseNotes]) {
    ensure(fs.existsSync(path.join(distDir, name)), `missing release artifact: ${name}`);
  }
  const tarballsOnDisk = fs.readdirSync(distDir).filter((name) => name.endsWith('.tgz')).sort();
  assert.deepEqual(tarballsOnDisk, assets.tarballs.slice().sort());

  const checksums = verifyChecksumManifest(distDir, assets.checksummed);
  assert.deepEqual(checksums.errors, [], `checksum verification failed: ${checksums.errors.join('; ')}`);
  summary.checksums = checksums.entries.length;

  const inventory = collectReleaseInventory(version);
  const licenseErrors = checkLicenseInventory(inventory);
  assert.deepEqual(licenseErrors, [], `license audit failed: ${licenseErrors.join('; ')}`);
  const expectedNotices = generateNotices(version);
  for (const noticesPath of [path.join(ROOT, 'THIRD_PARTY_NOTICES.md'), path.join(distDir, assets.notices)]) {
    ensure(fs.existsSync(noticesPath), `missing notices: ${path.relative(ROOT, noticesPath)}`);
    const actual = fs.readFileSync(noticesPath, 'utf8');
    assert.equal(normalizeNewlines(actual), normalizeNewlines(expectedNotices), `notices are out of date: ${path.relative(ROOT, noticesPath)}`);
  }
  summary.licenses = {
    project: inventory.projectPackages.length,
    npm: inventory.npmPackages.length,
    go: inventory.goModules.length,
  };

  const sbom = JSON.parse(fs.readFileSync(path.join(distDir, assets.sbom), 'utf8'));
  const sbomErrors = validateSbom(sbom, version, inventory);
  assert.deepEqual(sbomErrors, [], `SBOM validation failed: ${sbomErrors.join('; ')}`);
  summary.sbomComponents = sbom.components.length;

  const releaseNotes = fs.readFileSync(path.join(distDir, assets.releaseNotes), 'utf8');
  const notesErrors = validateReleaseNotes(releaseNotes, version);
  assert.deepEqual(notesErrors, [], `release notes validation failed: ${notesErrors.join('; ')}`);

  const hostLabel = `${process.platform}-${process.arch}`;
  const hostTarget = TARGETS.find((target) => target.label === hostLabel);
  ensure(hostTarget, `unsupported host platform ${hostLabel}`);
  const serverTarball = path.join(distDir, assets.serverTarball);
  const helperTarball = path.join(distDir, `gohtml-helper-${hostTarget.label}-${version}.tgz`);

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gohtml-release-verify-'));
  try {
    fs.writeFileSync(path.join(tempRoot, 'package.json'), JSON.stringify({ name: 'gohtml-release-verify', private: true }));
    execFileSync(npm, ['install', '--no-audit', '--no-fund', serverTarball, helperTarball], {
      cwd: tempRoot,
      stdio: 'pipe',
      shell: npmShell,
    });
    const installedRoot = path.join(tempRoot, 'node_modules', '@gohtml', 'language-server');
    const installedCli = path.join(installedRoot, 'dist', 'cli.js');
    ensure(fs.existsSync(installedCli), 'installed server tarball is missing dist/cli.js');
    const installedManifest = JSON.parse(fs.readFileSync(path.join(installedRoot, 'package.json'), 'utf8'));
    const installedFiles = listFilesRecursive(installedRoot);
    const serverErrors = validateServerPackage(installedManifest, version, installedFiles);
    assert.deepEqual(serverErrors, [], `server package validation failed: ${serverErrors.join('; ')}`);
    summary.serverFiles = installedFiles.length;

    const installedHelperRoot = path.join(tempRoot, 'node_modules', '@gohtml', `helper-${hostTarget.label}`);
    const installedHelper = path.join(installedHelperRoot, 'bin', hostTarget.exe);
    ensure(fs.existsSync(installedHelper), `installed helper missing: ${installedHelper}`);
    if (process.platform !== 'win32') fs.accessSync(installedHelper, fs.constants.X_OK);
    const helperManifest = JSON.parse(fs.readFileSync(path.join(installedHelperRoot, 'package.json'), 'utf8'));
    const helperFiles = listFilesRecursive(installedHelperRoot);
    const helperErrors = validateHelperPackage(helperManifest, hostTarget, version, helperFiles);
    assert.deepEqual(helperErrors, [], `helper package validation failed: ${helperErrors.join('; ')}`);

    await verifyLspSmoke(installedCli, path.join(tempRoot, 'release-lsp-project'), version);
    summary.lspSmoke = true;

    if (!skipNeovim) {
      const nvimSummary = await runNeovimSmoke(installedCli, tempRoot);
      assert.equal(nvimSummary.encoding, 'utf-16');
      assert.equal(nvimSummary.diagnostics, 0);
      assert.equal(nvimSummary.navigation, true);
      assert.equal(nvimSummary.completion, true);
      assert.equal(nvimSummary.health, true);
      assert.equal(nvimSummary.server_version, `gohtml-lsp ${version}`);
      summary.neovimSmoke = nvimSummary;
    } else {
      summary.neovimSmoke = 'skipped';
    }

    // Validate the documented go install fallback and helper-absent degradation.
    const gobin = path.join(tempRoot, 'gobin');
    fs.mkdirSync(gobin, { recursive: true });
    execFileSync('go', ['-C', path.join(ROOT, 'gohelper'), 'install', './cmd/gohtml-go-helper'], {
      cwd: ROOT,
      env: { ...process.env, GOBIN: gobin },
      stdio: 'pipe',
    });
    const fallbackHelper = path.join(gobin, hostTarget.exe);
    ensure(fs.existsSync(fallbackHelper), `go install fallback binary missing: ${fallbackHelper}`);
    await verifyLspSmoke(installedCli, path.join(tempRoot, 'release-fallback-project'), version, fallbackHelper);
    summary.goInstallFallback = true;

    const degradedRoot = path.join(tempRoot, 'degraded-install');
    fs.mkdirSync(degradedRoot, { recursive: true });
    fs.writeFileSync(path.join(degradedRoot, 'package.json'), JSON.stringify({ name: 'gohtml-degraded-verify', private: true }));
    execFileSync(npm, ['install', '--no-audit', '--no-fund', '--omit=optional', serverTarball], {
      cwd: degradedRoot,
      stdio: 'pipe',
      shell: npmShell,
    });
    const degradedCli = path.join(degradedRoot, 'node_modules', '@gohtml', 'language-server', 'dist', 'cli.js');
    ensure(fs.existsSync(degradedCli), 'degraded server install missing CLI');
    await verifyDegradedHtmlCss(degradedCli, tempRoot);
    summary.helperMissingDegradation = true;
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }

  console.log(JSON.stringify({ releaseVerify: 'ok', ...summary }));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exit(1);
});
