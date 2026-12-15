import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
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
  binaryExecutableName,
  expectedBinaryReleaseAssets,
  normalizeNewlines,
  sha256File,
  verifyChecksumManifest,
} from './release-lib.mjs';
import { PINNED_NODE_VERSION } from './node-runtime.mjs';
import { checkLicenseInventory, collectReleaseInventory } from './release-inventory.mjs';
import { generateNotices } from './generate-notices.mjs';
import { validateSbom } from './generate-sbom.mjs';
import { validateReleaseNotes } from './generate-release-notes.mjs';

const args = process.argv.slice(2);
const metadataOnly = args.includes('--metadata-only');
let targetArg: string | undefined;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--target' && args[i + 1]) targetArg = args[++i];
}
const distDir = path.join(ROOT, 'dist');
const SECRET_PATTERNS = [
  { name: 'private key', re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/ },
  { name: 'GitHub token', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/ },
  { name: 'npm token', re: /\bnpm_[A-Za-z0-9]{30,}\b/ },
  { name: 'AWS access key', re: /\bAKIA[0-9A-Z]{16}\b/ },
];

function ensure(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function listFilesRecursive(dir: string, prefix = ''): string[] {
  const entries: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) entries.push(...listFilesRecursive(path.join(dir, entry.name), relative));
    else if (entry.isFile()) entries.push(relative);
  }
  return entries.sort();
}

function sha256Buffer(data: Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function posAtEnd(text: string, needle: string, extra?: number): Position {
  const idx = text.indexOf(needle);
  if (idx < 0) throw new Error(`needle not found: ${needle}`);
  const offset = idx + (extra ?? needle.length);
  const lines = text.slice(0, offset).split('\n');
  return { line: lines.length - 1, character: lines[lines.length - 1].length };
}

function writeProject(dir: string, options: { completionFile?: boolean; htmlFile?: boolean } = {}): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'go.mod'), 'module example.com/binaryverify\n\ngo 1.25.0\n');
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

function sanitizedEnv(tempRoot: string, cacheDir: string): { env: NodeJS.ProcessEnv; sanitizedPath: string; shimDir: string } {
  const shimDir = path.join(tempRoot, 'no-node-bin');
  fs.mkdirSync(shimDir, { recursive: true });
  if (process.platform === 'win32') {
    for (const name of ['node.cmd', 'npm.cmd', 'npx.cmd']) {
      fs.writeFileSync(path.join(shimDir, name), '@echo off\r\nexit /b 1\r\n');
    }
  } else {
    for (const name of ['node', 'npm', 'npx']) {
      const file = path.join(shimDir, name);
      fs.writeFileSync(file, '#!/bin/sh\nexit 1\n');
      fs.chmodSync(file, 0o755);
    }
  }
  const namesToHide = ['node', 'node.exe', 'npm', 'npm.cmd', 'npx', 'npx.cmd', 'gohtml-go-helper', 'gohtml-go-helper.exe'];
  const keep = ['go', 'go.exe', 'nvim', 'nvim.exe', 'gopls', 'gopls.exe'];
  const entries = (process.env.PATH ?? '').split(path.delimiter).filter((dir) => {
    if (!dir) return false;
    const hasHidden = namesToHide.some((name) => fs.existsSync(path.join(dir, name)));
    if (!hasHidden) return true;
    return keep.some((name) => fs.existsSync(path.join(dir, name)));
  });
  const sanitizedPath = [shimDir, ...entries].join(path.delimiter);
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: sanitizedPath, GOHTML_CACHE_DIR: cacheDir };
  delete env.GOHTML_HELPER_BIN;
  delete env.GOHTML_LSP_SERVER;
  delete env.NODE_PATH;
  delete env.NODE_OPTIONS;
  return { env, sanitizedPath, shimDir };
}

function runCapture(executable: string, args: string[], env: NodeJS.ProcessEnv, cwd: string) {
  return spawnSync(executable, args, { cwd, env, encoding: 'utf8', timeout: 60_000 });
}

function verifyReleaseMetadata(version: string, assets: ReturnType<typeof expectedBinaryReleaseAssets>): Record<string, unknown> {
  for (const name of [...assets.uploadable, assets.releaseNotes]) {
    ensure(fs.existsSync(path.join(distDir, name)), `missing release artifact: ${name}`);
  }
  const executablesOnDisk = fs.readdirSync(distDir).filter((name) => /^gohtml-lsp-.*-(linux|darwin|win32)-(x64|arm64)(\.exe)?$/.test(name)).sort();
  assert.deepEqual(executablesOnDisk, assets.executables.slice().sort(), 'unexpected or missing executable asset set');
  if (process.platform !== 'win32') {
    for (const name of assets.executables) {
      const file = path.join(distDir, name);
      if (!name.endsWith('.exe')) fs.accessSync(file, fs.constants.X_OK);
    }
  }
  const checksums = verifyChecksumManifest(distDir, assets.checksummed);
  assert.deepEqual(checksums.errors, [], `checksum verification failed: ${checksums.errors.join('; ')}`);

  const inventory = collectReleaseInventory(version);
  const licenseErrors = checkLicenseInventory(inventory);
  assert.deepEqual(licenseErrors, [], `license audit failed: ${licenseErrors.join('; ')}`);
  const notices = generateNotices(version);
  for (const noticesPath of [path.join(ROOT, 'THIRD_PARTY_NOTICES.md'), path.join(distDir, assets.notices)]) {
    ensure(fs.existsSync(noticesPath), `missing notices: ${path.relative(ROOT, noticesPath)}`);
    assert.equal(normalizeNewlines(fs.readFileSync(noticesPath, 'utf8')), normalizeNewlines(notices), `notices out of date: ${path.relative(ROOT, noticesPath)}`);
  }
  assert.match(notices, /## Embedded Node\.js runtime/);
  assert.match(notices, new RegExp(`Component: \`node@${PINNED_NODE_VERSION.replace(/\./g, '\\.')}\``));

  const sbom = JSON.parse(fs.readFileSync(path.join(distDir, assets.sbom), 'utf8'));
  const sbomErrors = validateSbom(sbom, version, inventory);
  assert.deepEqual(sbomErrors, [], `SBOM validation failed: ${sbomErrors.join('; ')}`);
  const nodeComponent = sbom.components.find((component: any) => component.name === 'node' && component.version === PINNED_NODE_VERSION);
  ensure(nodeComponent, 'SBOM missing embedded Node runtime component');

  const releaseNotes = fs.readFileSync(path.join(distDir, assets.releaseNotes), 'utf8');
  const notesErrors = validateReleaseNotes(releaseNotes, version);
  assert.deepEqual(notesErrors, [], `release notes validation failed: ${notesErrors.join('; ')}`);
  for (const name of [assets.sbom, assets.notices, assets.releaseNotes, assets.checksums]) {
    const text = fs.readFileSync(path.join(distDir, name), 'utf8');
    for (const pattern of SECRET_PATTERNS) {
      ensure(!pattern.re.test(text), `secret-like ${pattern.name} content found in ${name}`);
    }
  }
  return {
    checksums: checksums.entries.length,
    licenses: {
      project: inventory.projectPackages.length,
      npm: inventory.npmPackages.length,
      go: inventory.goModules.length,
      node: inventory.nodeRuntime.version,
    },
    sbomComponents: sbom.components.length,
    executableSizes: Object.fromEntries(assets.executables.map((name) => [name, fs.statSync(path.join(distDir, name)).size])),
  };
}

async function runConcurrent(executable: string, args: string[], env: NodeJS.ProcessEnv, cwd: string): Promise<string[]> {
  const runOne = () => new Promise<string>((resolve, reject) => {
    const child = spawn(executable, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => { out += chunk; });
    child.stderr.on('data', (chunk: string) => { err += chunk; });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code !== 0) reject(new Error(`concurrent helper extraction failed (${code}): ${err}`));
      else resolve(out.trim());
    });
  });
  return Promise.all(Array.from({ length: 4 }, runOne));
}

async function verifyLspSmoke(executable: string, tempRoot: string, env: NodeJS.ProcessEnv, version: string): Promise<Record<string, unknown>> {
  const projectDir = path.join(tempRoot, 'lsp-project');
  writeProject(projectDir);
  const page = path.join(projectDir, 'page.gotmpl');
  const uri = pathToFileURL(page).href;
  const text = fs.readFileSync(page, 'utf8');
  const client = new LspTestClient({
    serverEntry: '',
    command: [executable, '--stdio'],
    cwd: projectDir,
    env: { ...env, GOHTML_HELPER_BIN: '' },
  });
  try {
    await client.start(projectDir);
    client.didOpen(uri, 'gotmpl', text);
    const pos = posAtEnd(text, '{{.User.Email}}', '{{.User.'.length);
    let items: CompletionItem[] = [];
    const deadline = Date.now() + 20_000;
    while (!items.some((item) => item.label === 'Email') && Date.now() < deadline) {
      items = await client.completion(uri, pos, 5000);
      if (!items.some((item) => item.label === 'Email')) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(items.some((item) => item.label === 'Email'), `binary LSP completion missing Email: ${JSON.stringify(items.map((item) => item.label))}`);
    const hoverPos = posAtEnd(text, '{{.User.Email}}', '{{.User.Email'.length);
    const hover: Hover | null = await client.hover(uri, hoverPos, 5000);
    const hoverText = typeof hover?.contents === 'string' ? hover.contents : (hover?.contents as any)?.value ?? '';
    assert.match(hoverText, /Email/);
    const def = await client.request<any[]>('textDocument/definition', { textDocument: { uri }, position: hoverPos }, 5000);
    assert.ok(Array.isArray(def) && def.length > 0);
    assert.match(String(def[0].targetUri ?? def[0].uri ?? ''), /main\.go$/);
    assert.deepEqual(await client.diagnostic(uri, 10_000), []);
  } finally {
    await client.dispose();
  }

  // Full fixture exercises embedded HTML/CSS/TypeScript/Volar service dependencies.
  const fixtureDir = path.join(ROOT, 'fixtures', 'phase1');
  const fixturePage = path.join(fixtureDir, 'page.gotmpl');
  const fixtureText = fs.readFileSync(fixturePage, 'utf8');
  const fixtureUri = pathToFileURL(fixturePage).href;
  const lines = fixtureText.split('\n');
  const styleLine = lines.findIndex((line) => line.includes('.card {'));
  const fixtureClient = new LspTestClient({
    serverEntry: '',
    command: [executable, '--stdio'],
    cwd: fixtureDir,
    env: { ...env, GOHTML_HELPER_BIN: '' },
  });
  try {
    await fixtureClient.start(fixtureDir);
    fixtureClient.didOpen(fixtureUri, 'gotmpl', fixtureText);
    let cssLabels: string[] = [];
    const cssDeadline = Date.now() + 20_000;
    while (!cssLabels.includes('color') && Date.now() < cssDeadline) {
      const items = await fixtureClient.completion(fixtureUri, { line: styleLine + 2, character: 0 }, 5000);
      cssLabels = items.map((item) => item.label);
      if (!cssLabels.includes('color')) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(cssLabels.includes('color'), `binary LSP CSS completion missing color: ${JSON.stringify(cssLabels.slice(0, 20))}`);
    const tsPos = posAtEnd(fixtureText, 'const role = web.');
    let tsLabels: string[] = [];
    const tsDeadline = Date.now() + 20_000;
    while (!tsLabels.includes('formatRole') && Date.now() < tsDeadline) {
      const items = await fixtureClient.completion(fixtureUri, tsPos, 5000);
      tsLabels = items.map((item) => item.label);
      if (!tsLabels.includes('formatRole')) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(tsLabels.includes('formatRole'), `binary LSP TypeScript completion missing formatRole: ${JSON.stringify(tsLabels.slice(0, 20))}`);
  } finally {
    await fixtureClient.dispose();
  }
  const versionOut = execFileSync(executable, ['--version'], { cwd: projectDir, env, encoding: 'utf8' }).trim();
  assert.equal(versionOut, `gohtml-lsp ${version}`);
  return { lspSmoke: true, browserServices: true };
}

async function verifyNeovimSmoke(
  executable: string,
  pluginDir: string,
  tempRoot: string,
  env: NodeJS.ProcessEnv,
  version: string,
): Promise<Record<string, unknown>> {
  const projectDir = path.join(tempRoot, 'nvim-project');
  writeProject(projectDir, { completionFile: true, htmlFile: true });
  const resultFile = path.join(tempRoot, 'nvim-result.json');
  const luaScript = path.join(ROOT, 'packages', 'language-server', 'test', 'neovim', 'release_smoke.lua');
  const childEnv: NodeJS.ProcessEnv = { ...env };
  delete childEnv.GOHTML_HELPER_BIN;
  delete childEnv.GOHTML_LSP_SERVER;
  delete childEnv.GOHTML_NODE;
  delete childEnv.GOHTML_SERVER_ENTRY;
  Object.assign(childEnv, {
    GOHTML_SERVER_BIN: executable,
    GOHTML_PROJECT_DIR: projectDir,
    GOHTML_RUNTIME: pluginDir,
    GOHTML_RESULT_FILE: resultFile,
  });
  await new Promise<void>((resolve, reject) => {
    const child = spawn('nvim', ['--headless', '-u', 'NONE', '-n', '-l', luaScript], {
      cwd: ROOT,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => { stdout += chunk; });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
      if (process.env.GOHTML_LSP_TEST_VERBOSE) process.stderr.write(`[binary-neovim] ${chunk}`);
    });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`binary Neovim smoke timed out\nstdout:\n${stdout}\nstderr:\n${stderr}`));
    }, 120_000);
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`binary Neovim smoke failed (${code})\nstdout:\n${stdout}\nstderr:\n${stderr}`));
      } else resolve();
    });
  });
  const summary = JSON.parse(fs.readFileSync(resultFile, 'utf8')) as Record<string, unknown>;
  assert.equal(summary.encoding, 'utf-16');
  assert.equal(summary.diagnostics, 0);
  assert.equal(summary.navigation, true);
  assert.equal(summary.completion, true);
  assert.equal(summary.health, true);
  assert.equal(summary.commands, true);
  assert.equal(summary.formatNoop, true);
  assert.equal(summary.noGopls, true);
  assert.equal(summary.htmlOptIn, true);
  assert.equal(summary.server_version, `gohtml-lsp ${version}`);
  return { neovimSmoke: summary };
}

async function verifyDegradedNoHelper(executable: string, tempRoot: string, env: NodeJS.ProcessEnv): Promise<Record<string, unknown>> {
  const blockedCache = path.join(tempRoot, 'blocked-cache-file');
  fs.writeFileSync(blockedCache, 'not a directory');
  const degradedEnv = { ...env, GOHTML_CACHE_DIR: blockedCache, GOHTML_HELPER_BIN: '' };
  const helperAttempt = runCapture(executable, ['--print-helper-path'], degradedEnv, tempRoot);
  assert.notEqual(helperAttempt.status, 0, 'helper extraction should fail with blocked cache');
  assert.match(helperAttempt.stderr, /embedded helper/i);

  const fixtureDir = path.join(ROOT, 'fixtures', 'phase1');
  const page = path.join(fixtureDir, 'page.gotmpl');
  const uri = pathToFileURL(page).href;
  const text = fs.readFileSync(page, 'utf8');
  const lines = text.split('\n');
  const styleLine = lines.findIndex((line) => line.includes('.card {'));
  const client = new LspTestClient({
    serverEntry: '',
    command: [executable, '--stdio'],
    cwd: fixtureDir,
    env: degradedEnv,
  });
  try {
    await client.start(fixtureDir);
    client.didOpen(uri, 'gotmpl', text);
    let labels: string[] = [];
    const deadline = Date.now() + 20_000;
    while (!labels.includes('color') && Date.now() < deadline) {
      const items = await client.completion(uri, { line: styleLine + 2, character: 0 }, 5000);
      labels = items.map((item) => item.label);
      if (!labels.includes('color')) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(labels.includes('color'), `degraded binary missing CSS completion: ${JSON.stringify(labels.slice(0, 20))}`);
    assert.ok(labels.includes('display'));
    const tsPos = posAtEnd(text, 'const role = web.');
    let tsLabels: string[] = [];
    const tsDeadline = Date.now() + 20_000;
    while (!tsLabels.includes('formatRole') && Date.now() < tsDeadline) {
      const items = await client.completion(uri, tsPos, 5000);
      tsLabels = items.map((item) => item.label);
      if (!tsLabels.includes('formatRole')) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(tsLabels.includes('formatRole'), `degraded binary missing TypeScript completion: ${JSON.stringify(tsLabels.slice(0, 20))}`);
    const brokenUri = pathToFileURL(path.join(fixtureDir, 'broken-no-helper.gotmpl')).href;
    client.didOpen(brokenUri, 'gotmpl', '<h1>{{.User.Name}</h1>\n', 1);
    const diagnostics = await client.waitForDiagnostics(brokenUri, (items) => items.some((d) => d.code === 'template/parse'), 30_000);
    assert.ok(diagnostics.some((d) => d.code === 'template/parse'));
  } finally {
    await client.dispose();
  }
  return { degradedNoHelper: true };
}

async function verifyTargetExecutable(target: (typeof TARGETS)[number], executable: string, version: string): Promise<Record<string, unknown>> {
  ensure(target.label === `${process.platform}-${process.arch}`, `cannot execute ${target.label} binary on ${process.platform}-${process.arch}`);
  if (target.platform !== 'win32') fs.accessSync(executable, fs.constants.X_OK);
  const size = fs.statSync(executable).size;
  if (size > 150 * 1024 * 1024) {
    console.warn(`[verify-binary] ${path.basename(executable)} is ${(size / 1024 / 1024).toFixed(1)} MB (SHOULD target <=150 MB); record accepted size deviation`);
  }
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), `gohtml-binary-verify-${target.label}-`));
  try {
    const cacheDir = path.join(tempRoot, 'cache');
    const { env } = sanitizedEnv(tempRoot, cacheDir);
    const versionResult = runCapture(executable, ['--version'], env, tempRoot);
    assert.equal(versionResult.status, 0, versionResult.stderr);
    assert.equal(versionResult.stdout.trim(), `gohtml-lsp ${version}`);

    const helpResult = runCapture(executable, ['--help'], env, tempRoot);
    assert.equal(helpResult.status, 0, helpResult.stderr);
    for (const expected of ['--stdio', '--config', '--extract-plugin', '--print-helper-path', '--print-manifest']) {
      assert.ok(helpResult.stdout.includes(expected), `--help missing ${expected}`);
    }

    const manifestResult = runCapture(executable, ['--print-manifest'], env, tempRoot);
    assert.equal(manifestResult.status, 0, manifestResult.stderr);
    const manifest = JSON.parse(manifestResult.stdout.trim());
    assert.equal(manifest.version, version);
    assert.equal(manifest.target, target.label);
    assert.equal(manifest.nodeVersion, PINNED_NODE_VERSION);
    assert.match(manifest.nodeBinarySha256, /^[a-f0-9]{64}$/);
    assert.match(manifest.helperSha256, /^[a-f0-9]{64}$/);
    assert.equal(manifest.helperName, target.exe);
    const tsVersion = JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules', 'typescript', 'package.json'), 'utf8')).version;
    assert.equal(manifest.typescriptVersion, tsVersion);

    // Plugin extraction: fresh, idempotent, conflict refusal, --force, and byte equality.
    const pluginDir = path.join(tempRoot, 'plugin');
    const extract = runCapture(executable, ['--extract-plugin', pluginDir], env, tempRoot);
    assert.equal(extract.status, 0, extract.stderr);
    const sourcePluginDir = path.join(ROOT, 'packages', 'nvim');
    assert.deepEqual(listFilesRecursive(pluginDir), listFilesRecursive(sourcePluginDir));
    for (const relative of listFilesRecursive(sourcePluginDir)) {
      assert.ok(
        fs.readFileSync(path.join(pluginDir, relative)).equals(fs.readFileSync(path.join(sourcePluginDir, relative))),
        `extracted plugin differs: ${relative}`,
      );
    }
    const extractAgain = runCapture(executable, ['--extract-plugin', pluginDir], env, tempRoot);
    assert.equal(extractAgain.status, 0, extractAgain.stderr);
    const conflictFile = path.join(pluginDir, 'plugin', 'gohtml.lua');
    fs.appendFileSync(conflictFile, '\n-- local modification\n');
    const conflict = runCapture(executable, ['--extract-plugin', pluginDir], env, tempRoot);
    assert.notEqual(conflict.status, 0, 'plugin extraction must fail on differing files without --force');
    assert.match(conflict.stderr, /--force/);
    const forced = runCapture(executable, ['--extract-plugin', pluginDir, '--force'], env, tempRoot);
    assert.equal(forced.status, 0, forced.stderr);
    assert.ok(fs.readFileSync(conflictFile).equals(fs.readFileSync(path.join(sourcePluginDir, 'plugin', 'gohtml.lua'))));
    const missingArg = runCapture(executable, ['--extract-plugin'], env, tempRoot);
    assert.notEqual(missingArg.status, 0, '--extract-plugin without directory must fail');

    // Helper extraction/cache/recovery/concurrency.
    const helperResult = runCapture(executable, ['--print-helper-path'], env, tempRoot);
    assert.equal(helperResult.status, 0, helperResult.stderr);
    const helperPath = helperResult.stdout.trim();
    const expectedHelperPath = path.join(cacheDir, version, target.label, manifest.helperSha256, target.exe);
    assert.equal(helperPath, expectedHelperPath);
    ensure(fs.existsSync(helperPath), `extracted helper missing: ${helperPath}`);
    if (target.platform !== 'win32') fs.accessSync(helperPath, fs.constants.X_OK);
    assert.equal(sha256File(helperPath), manifest.helperSha256);
    const helperAgain = runCapture(executable, ['--print-helper-path'], env, tempRoot);
    assert.equal(helperAgain.stdout.trim(), helperPath);
    fs.writeFileSync(helperPath, 'corrupted helper');
    const recovered = runCapture(executable, ['--print-helper-path'], env, tempRoot);
    assert.equal(recovered.status, 0, recovered.stderr);
    assert.equal(sha256File(helperPath), manifest.helperSha256);

    const concurrentCache = path.join(tempRoot, 'concurrent-cache');
    const concurrentEnv = { ...env, GOHTML_CACHE_DIR: concurrentCache };
    const paths = await runConcurrent(executable, ['--print-helper-path'], concurrentEnv, tempRoot);
    assert.equal(new Set(paths).size, 1, `concurrent extraction returned different paths: ${JSON.stringify(paths)}`);
    assert.equal(sha256File(paths[0]), manifest.helperSha256);

    // Read-only install directory: run from a read-only directory and do not write beside executable.
    const readonlyDir = path.join(tempRoot, 'readonly-install');
    fs.mkdirSync(readonlyDir, { recursive: true });
    const readonlyExe = path.join(readonlyDir, path.basename(executable));
    fs.copyFileSync(executable, readonlyExe);
    if (target.platform !== 'win32') fs.chmodSync(readonlyExe, 0o755);
    if (target.platform !== 'win32') fs.chmodSync(readonlyDir, 0o555);
    try {
      const roRun = runCapture(readonlyExe, ['--version'], env, tempRoot);
      assert.equal(roRun.status, 0, roRun.stderr);
      const roHelper = runCapture(readonlyExe, ['--print-helper-path'], env, tempRoot);
      assert.equal(roHelper.status, 0, roHelper.stderr);
      assert.deepEqual(fs.readdirSync(readonlyDir), [path.basename(executable)]);
    } finally {
      if (target.platform !== 'win32') fs.chmodSync(readonlyDir, 0o755);
    }

    if (target.platform === 'darwin' && process.platform === 'darwin') {
      execFileSync('codesign', ['--verify', '--strict', executable], { stdio: 'pipe' });
      execFileSync('codesign', ['--verify', '--strict', helperPath], { stdio: 'pipe' });
    }

    const lsp = await verifyLspSmoke(executable, tempRoot, env, version);
    const nvim = await verifyNeovimSmoke(executable, pluginDir, tempRoot, env, version);
    const degraded = await verifyDegradedNoHelper(executable, tempRoot, env);

    return {
      target: target.label,
      executable: path.basename(executable),
      sizeMB: Math.round((size / 1024 / 1024) * 10) / 10,
      manifest,
      pluginFiles: listFilesRecursive(pluginDir).length,
      helperPath,
      ...lsp,
      ...nvim,
      ...degraded,
    };
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

async function main(): Promise<void> {
  const version = assertManifests();
  const assets = expectedBinaryReleaseAssets(version);
  const metadataPresent = fs.existsSync(path.join(distDir, assets.checksums)) || fs.existsSync(path.join(distDir, assets.sbom));
  const summary: Record<string, unknown> = { version };

  if (metadataOnly) {
    summary.releaseMetadata = verifyReleaseMetadata(version, assets);
    console.log(JSON.stringify({ verifyBinary: 'ok', ...summary }));
    return;
  }

  if (!targetArg || metadataPresent) {
    summary.releaseMetadata = verifyReleaseMetadata(version, assets);
  }
  const targetLabel = targetArg ?? `${process.platform}-${process.arch}`;
  const target = TARGETS.find((candidate) => candidate.label === targetLabel);
  ensure(target, `unsupported target: ${targetLabel}`);
  const executable = path.join(distDir, binaryExecutableName(version, target));
  ensure(fs.existsSync(executable), `missing target executable: ${path.relative(ROOT, executable)}`);
  summary.targetVerification = await verifyTargetExecutable(target, executable, version);
  console.log(JSON.stringify({ verifyBinary: 'ok', ...summary }));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exit(1);
});
