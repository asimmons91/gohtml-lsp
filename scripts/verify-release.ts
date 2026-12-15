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

function writeProject(dir: string, options: { completionFile?: boolean; htmlFile?: boolean } = {}): void {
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
  if (options.htmlFile) {
    fs.writeFileSync(path.join(dir, 'page.html'), '<p>{{.User.Email}}</p>\n');
  }
}

const SECRET_PATTERNS = [
  { name: 'private key', re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/ },
  { name: 'GitHub token', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/ },
  { name: 'npm token', re: /\bnpm_[A-Za-z0-9]{30,}\b/ },
  { name: 'AWS access key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'assigned secret', re: /\b(?:AWS_SECRET_ACCESS_KEY|GITHUB_TOKEN|NPM_TOKEN)\s*[:=]\s*["'][^"']{8,}["']/ },
];

function scanDirectoryForSecrets(dir: string, label: string): void {
  for (const relative of listFilesRecursive(dir)) {
    const file = path.join(dir, relative);
    const buffer = fs.readFileSync(file);
    if (buffer.includes(0)) continue;
    const text = buffer.toString('utf8');
    for (const pattern of SECRET_PATTERNS) {
      if (pattern.re.test(text)) {
        throw new Error(`${label}: secret-like ${pattern.name} content found in ${relative}`);
      }
    }
  }
}

function scanTextFileForSecrets(file: string, label: string): void {
  const text = fs.readFileSync(file, 'utf8');
  for (const pattern of SECRET_PATTERNS) {
    if (pattern.re.test(text)) {
      throw new Error(`${label}: secret-like ${pattern.name} content found in ${path.relative(ROOT, file)}`);
    }
  }
}

function tarEntries(file: string): { name: string; mode: string }[] {
  const output = execFileSync('tar', ['-tvzf', file], { encoding: 'utf8' });
  const entries: { name: string; mode: string }[] = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line) continue;
    const mode = line.split(/\s+/)[0] ?? '';
    const match = /\s(package\/.+)$/.exec(line);
    if (!match) throw new Error(`could not parse tar entry: ${line}`);
    const name = match[1].slice('package/'.length).replace(/^\.\//, '');
    if (mode.startsWith('d')) continue;
    entries.push({ name, mode });
  }
  return entries;
}

function extractTarball(file: string, dest: string): string {
  fs.mkdirSync(dest, { recursive: true });
  execFileSync('tar', ['-xzf', file, '-C', dest], { stdio: 'pipe' });
  const packageDir = path.join(dest, 'package');
  ensure(fs.existsSync(packageDir), `extracted tarball missing package/: ${file}`);
  return packageDir;
}

function verifyAllReleaseTarballs(version: string, tempRoot: string): number {
  const assets = expectedReleaseAssets(version);
  const extractRoot = path.join(tempRoot, 'tarballs');
  let validated = 0;
  for (const tarball of assets.tarballs) {
    const file = path.join(distDir, tarball);
    const entries = tarEntries(file);
    const files = entries.map((entry) => entry.name).sort();
    const packageDir = extractTarball(file, path.join(extractRoot, tarball.replace(/\.tgz$/, '')));
    const extractedFiles = listFilesRecursive(packageDir).sort();
    assert.deepEqual(extractedFiles, files, `${tarball}: extracted file list differs from archive listing`);
    const manifest = JSON.parse(fs.readFileSync(path.join(packageDir, 'package.json'), 'utf8'));
    if (tarball === assets.serverTarball) {
      const errors = validateServerPackage(manifest, version, files);
      assert.deepEqual(errors, [], `server tarball validation failed: ${errors.join('; ')}`);
    } else {
      const target = TARGETS.find((candidate) => tarball === `gohtml-helper-${candidate.label}-${version}.tgz`);
      ensure(target, `unexpected release tarball ${tarball}`);
      const errors = validateHelperPackage(manifest, target, version, files);
      assert.deepEqual(errors, [], `${tarball} validation failed: ${errors.join('; ')}`);
      if (target.platform !== 'win32' && process.platform !== 'win32') {
        const binaryEntry = entries.find((entry) => entry.name === `bin/${target.exe}`);
        ensure(binaryEntry, `${tarball}: helper binary entry missing`);
        ensure(binaryEntry.mode.startsWith('-rwx'), `${tarball}: helper binary is not executable in archive (mode ${binaryEntry.mode})`);
      }
    }
    scanDirectoryForSecrets(packageDir, tarball);
    validated += 1;
  }
  for (const name of [assets.sbom, assets.notices, assets.releaseNotes, assets.checksums]) {
    scanTextFileForSecrets(path.join(distDir, name), name);
  }
  return validated;
}

function runNeovimScript(
  script: string,
  env: NodeJS.ProcessEnv,
  resultFile: string,
  timeoutMs = 120_000,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const child = spawn('nvim', ['--headless', '-u', 'NONE', '-n', '-l', script], {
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
    }, timeoutMs);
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

function sanitizedPath(): string {
  const dirs = (process.env.PATH ?? '').split(path.delimiter);
  return dirs
    .filter((dir) => {
      if (!dir) return false;
      return !['gohtml-go-helper', 'gohtml-go-helper.exe'].some((name) => fs.existsSync(path.join(dir, name)));
    })
    .join(path.delimiter);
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
  const env = { ...process.env, GOHTML_HELPER_BIN: '', PATH: sanitizedPath() };
  const client = new LspTestClient({
    serverEntry: installedCli,
    cwd: fixtureDir,
    env,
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
    assert.ok(labels.includes('display'), `degraded server missing CSS display completion: ${JSON.stringify(labels.slice(0, 20))}`);

    const tsPos = posAtEnd(text, 'const role = web.');
    let tsLabels: string[] = [];
    const tsDeadline = Date.now() + 15_000;
    while (!tsLabels.includes('formatRole') && Date.now() < tsDeadline) {
      const items = await client.completion(uri, tsPos, 5000);
      tsLabels = items.map((item) => item.label);
      if (!tsLabels.includes('formatRole')) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(tsLabels.includes('formatRole'), `degraded server missing TypeScript completion: ${JSON.stringify(tsLabels.slice(0, 20))}`);

    const brokenUri = pathToFileURL(path.join(fixtureDir, 'broken-no-helper.gotmpl')).href;
    const broken = '<h1>{{.User.Name}</h1>\n';
    client.didOpen(brokenUri, 'gotmpl', broken, 1);
    client.didChangeFull(brokenUri, broken, 2);
    const diagnostics = await client.waitForDiagnostics(
      brokenUri,
      (value) => value.some((diagnostic) => diagnostic.code === 'template/parse'),
      30_000,
    );
    assert.ok(diagnostics.some((diagnostic) => diagnostic.code === 'template/parse'));
  } finally {
    await client.dispose();
  }
}

function runNeovimSmoke(
  installedCli: string,
  tempRoot: string,
): Promise<Record<string, unknown>> {
  const projectDir = path.join(tempRoot, 'release-nvim-project');
  writeProject(projectDir, { completionFile: true, htmlFile: true });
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
  return runNeovimScript(luaScript, env, resultFile);
}

async function verifyDegradedHealth(
  installedCli: string,
  tempRoot: string,
): Promise<void> {
  const projectDir = path.join(tempRoot, 'release-degraded-project');
  writeProject(projectDir);
  const resultFile = path.join(tempRoot, 'release-degraded-health.json');
  const luaScript = path.join(ROOT, 'packages', 'language-server', 'test', 'neovim', 'degraded_health.lua');
  const env = { ...process.env, PATH: sanitizedPath() };
  delete env.GOHTML_HELPER_BIN;
  delete env.GOHTML_LSP_SERVER;
  Object.assign(env, {
    GOHTML_NODE: process.execPath,
    GOHTML_SERVER_ENTRY: installedCli,
    GOHTML_PROJECT_DIR: projectDir,
    GOHTML_RUNTIME: path.join(ROOT, 'packages', 'nvim'),
    GOHTML_RESULT_FILE: resultFile,
  });
  const summary = await runNeovimScript(luaScript, env, resultFile, 60_000);
  assert.equal(summary.helperWarning, true, `degraded health missing helper warning: ${JSON.stringify(summary)}`);
  assert.equal(summary.packagedWarning, true, `degraded health missing packaged-helper warning: ${JSON.stringify(summary)}`);
  assert.deepEqual(summary.errors, [], `degraded health reported errors: ${JSON.stringify(summary.errors)}`);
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
  const degradedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gohtml-degraded-verify-'));
  try {
    summary.tarballsValidated = verifyAllReleaseTarballs(version, tempRoot);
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

    const installedBin = path.join(
      tempRoot,
      'node_modules',
      '.bin',
      process.platform === 'win32' ? 'gohtml-lsp.cmd' : 'gohtml-lsp',
    );
    ensure(fs.existsSync(installedBin), `installed bin shim missing: ${installedBin}`);
    const binVersion = execFileSync(installedBin, ['--version'], {
      cwd: tempRoot,
      encoding: 'utf8',
      shell: process.platform === 'win32',
    }).trim();
    assert.equal(binVersion, `gohtml-lsp ${version}`);

    await verifyLspSmoke(installedCli, path.join(tempRoot, 'release-lsp-project'), version);
    summary.lspSmoke = true;

    if (!skipNeovim) {
      const nvimSummary = await runNeovimSmoke(installedCli, tempRoot);
      assert.equal(nvimSummary.encoding, 'utf-16');
      assert.equal(nvimSummary.diagnostics, 0);
      assert.equal(nvimSummary.navigation, true);
      assert.equal(nvimSummary.completion, true);
      assert.equal(nvimSummary.health, true);
      assert.equal(nvimSummary.commands, true);
      assert.equal(nvimSummary.formatNoop, true);
      assert.equal(nvimSummary.noGopls, true);
      assert.equal(nvimSummary.htmlOptIn, true);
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

    fs.writeFileSync(path.join(degradedRoot, 'package.json'), JSON.stringify({ name: 'gohtml-degraded-verify', private: true }));
    execFileSync(npm, ['install', '--no-audit', '--no-fund', '--omit=optional', serverTarball], {
      cwd: degradedRoot,
      stdio: 'pipe',
      shell: npmShell,
    });
    const degradedCli = path.join(degradedRoot, 'node_modules', '@gohtml', 'language-server', 'dist', 'cli.js');
    ensure(fs.existsSync(degradedCli), 'degraded server install missing CLI');
    await verifyDegradedHtmlCss(degradedCli, tempRoot);
    if (!skipNeovim) {
      await verifyDegradedHealth(degradedCli, tempRoot);
    }
    summary.helperMissingDegradation = true;
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    fs.rmSync(degradedRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }

  console.log(JSON.stringify({ releaseVerify: 'ok', ...summary }));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exit(1);
});
