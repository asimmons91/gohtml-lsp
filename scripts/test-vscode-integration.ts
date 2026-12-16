#!/usr/bin/env tsx
// Downloads/uses VS Code, installs a canonical VSIX into an isolated extensions
// directory, and runs the extension integration suite against an isolated
// fixture with external Node/npm hidden from the extension server environment.
import { spawnSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ROOT,
  TARGETS,
  VSCODE_TEST_STABLE_VERSION,
  assertManifests,
  expectedBinaryReleaseAssets,
  getReleaseVersion,
} from './release-lib.mjs';
import {
  downloadAndUnzipVSCode,
  resolveCliPathFromVSCodeExecutablePath,
} from '@vscode/test-electron';
import { extractZip } from './vsix-utils.mjs';

interface Options {
  version: string;
  vsix?: string;
  executable?: string;
  cli?: string;
  keepTemp: boolean;
}

function parseArgs(argv: string[]): Options {
  const options: Options = { version: VSCODE_TEST_STABLE_VERSION, keepTemp: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--vscode-version' && argv[i + 1]) options.version = argv[++i];
    else if (argv[i] === '--vsix' && argv[i + 1]) options.vsix = path.resolve(argv[++i]);
    else if (argv[i] === '--vscode-executable' && argv[i + 1]) options.executable = path.resolve(argv[++i]);
    else if (argv[i] === '--vscode-cli' && argv[i + 1]) options.cli = path.resolve(argv[++i]);
    else if (argv[i] === '--keep-temp') options.keepTemp = true;
  }
  if (!options.executable && process.env.GOHTML_VSCODE_EXECUTABLE) {
    options.executable = path.resolve(process.env.GOHTML_VSCODE_EXECUTABLE);
  }
  if (!options.cli && process.env.GOHTML_VSCODE_CLI) {
    options.cli = path.resolve(process.env.GOHTML_VSCODE_CLI);
  }
  return options;
}

function commandExists(directory: string, names: string[]): boolean {
  return names.some((name) => fs.existsSync(path.join(directory, name)));
}

function sanitizedEnvironment(tempRoot: string, extra: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const hidden = ['node', 'node.exe', 'npm', 'npm.cmd', 'npx', 'npx.cmd', 'gohtml-go-helper', 'gohtml-go-helper.exe'];
  const keep = process.platform === 'win32' ? ['go.exe', 'gopls.exe'] : ['go', 'gopls'];
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  const cleanDirs = dirs.filter((dir) => !commandExists(dir, hidden));
  const allowedBin = path.join(tempRoot, 'bin');
  fs.mkdirSync(allowedBin, { recursive: true });
  let copiedGoSource: string | undefined;
  for (const name of keep) {
    const sourceDir = dirs.find((dir) => fs.existsSync(path.join(dir, name)));
    if (!sourceDir) continue;
    // Keep the original directory on PATH when it is already clean; copying a
    // Go toolchain binary (especially go.exe on Windows) breaks GOROOT lookup.
    if (cleanDirs.includes(sourceDir)) continue;
    const source = path.join(sourceDir, name);
    const destination = path.join(allowedBin, name);
    try {
      if (process.platform === 'win32') {
        fs.copyFileSync(source, destination);
        if (name === 'go.exe') copiedGoSource = source;
      } else {
        fs.symlinkSync(source, destination);
      }
    } catch {
      // best effort
    }
  }
  const sanitizedPath = [allowedBin, ...cleanDirs].join(path.delimiter);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: sanitizedPath,
    ...extra,
  };
  if (copiedGoSource) {
    const goroot = spawnSync(copiedGoSource, ['env', 'GOROOT'], { encoding: 'utf8' });
    if (goroot.status === 0 && goroot.stdout.trim()) env.GOROOT = goroot.stdout.trim();
  }
  for (const hiddenName of hidden) {
    for (const dir of sanitizedPath.split(path.delimiter)) {
      if (fs.existsSync(path.join(dir, hiddenName))) {
        throw new Error(`sanitized integration PATH still exposes ${hiddenName} in ${dir}`);
      }
    }
  }
  delete env.GOHTML_HELPER_BIN;
  delete env.GOHTML_LSP_SERVER;
  delete env.NODE_PATH;
  delete env.NODE_OPTIONS;
  return env;
}

function prepareFixture(tempRoot: string): string {
  const fixture = path.join(tempRoot, 'workspace');
  fs.cpSync(path.join(ROOT, 'fixtures', 'phase1'), fixture, { recursive: true });
  fs.mkdirSync(path.join(fixture, 'html-opt'), { recursive: true });
  fs.mkdirSync(path.join(fixture, '.vscode'), { recursive: true });
  fs.writeFileSync(path.join(fixture, 'html-opt', 'page.html'), '<p>{{.User.}}</p>\n');
  fs.writeFileSync(path.join(fixture, 'other.html'), '<!doctype html><p>ordinary html</p>\n');
  fs.writeFileSync(
    path.join(fixture, 'format.gotmpl'),
    '<div>\n{{if .Active}}\n<span>{{.User.Name}}</span>\n{{end}}\n</div>\n',
  );
  fs.writeFileSync(path.join(fixture, 'broken.gotmpl'), '<h1>{{.User.Name}</h1>\n');
  fs.writeFileSync(
    path.join(fixture, '.gohtml-lsp.json'),
    `${JSON.stringify({
      templateRoots: ['.'],
      templateExtensions: ['.gotmpl', '.gohtml', '.tmpl', '.html'],
      templateSets: [
        { files: ['html-opt/page.html'], dataType: 'PageData' },
        { files: ['format.gotmpl'], dataType: 'PageData' },
      ],
      format: { enabled: false, prettier: false, tabWidth: 2, useTabs: false },
    }, null, 2)}\n`,
  );
  fs.writeFileSync(
    path.join(fixture, '.vscode', 'settings.json'),
    `${JSON.stringify({ 'files.associations': { '**/html-opt/*.html': 'gotmpl' } }, null, 2)}\n`,
  );
  return fixture;
}

function runCli(cliExecutable: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): string {
  const result = spawnSync(cliExecutable, args, {
    cwd,
    env,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  if (result.status !== 0) {
    throw new Error(`VS Code CLI failed (${String(result.status)}): ${cliExecutable} ${args.join(' ')}\n${result.stdout}\n${result.stderr}`);
  }
  return (result.stdout ?? '').trim();
}

function supportsOzoneHeadless(version: string): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!match) return true;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  // Electron 29 (VS Code 1.91) hangs with --ozone-platform=headless; use Xvfb
  // for the minimum-floor compatibility job instead.
  return major > 1 || (major === 1 && minor >= 100);
}

function collectLogTail(tempRoot: string, maxChars = 12000): string {
  const logsRoot = path.join(tempRoot, 'rd', 'logs');
  if (!fs.existsSync(logsRoot)) return '(no VS Code logs)';
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/gohtml-lsp|Go HTML Template LSP|[\\/]main\.log$/.test(full)) files.push(full);
    }
  };
  walk(logsRoot);
  const chunks: string[] = [];
  for (const file of files.sort()) {
    try {
      const text = fs.readFileSync(file, 'utf8');
      const tail = text.length > 6000 ? text.slice(-6000) : text;
      chunks.push(`--- ${path.relative(tempRoot, file)} ---\n${tail}`);
    } catch {
      // best effort
    }
  }
  const joined = chunks.join('\n');
  return joined.length > maxChars ? joined.slice(-maxChars) : joined || '(no matching log files)';
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const version = assertManifests(getReleaseVersion());
  const hostTarget = TARGETS.find((target) => target.label === `${process.platform}-${process.arch}`);
  if (!hostTarget) throw new Error(`no VSIX target for host ${process.platform}-${process.arch}`);
  const vsix = options.vsix ?? path.join(ROOT, 'dist', expectedBinaryReleaseAssets(version).vsixs[TARGETS.indexOf(hostTarget)]);
  if (!fs.existsSync(vsix)) throw new Error(`missing VSIX for integration test: ${vsix}`);
  if (!fs.existsSync(path.join(ROOT, 'packages', 'vscode', 'out', 'extension.js'))) {
    throw new Error('missing packages/vscode/out/extension.js; run npm run build:vscode first');
  }

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ghl-'));
  const installedExtensionsDir = path.join(tempRoot, 'ext');
  const userDataDir = path.join(tempRoot, 'ud');
  const runUserDataDir = path.join(tempRoot, 'rd');
  const cacheDir = path.join(tempRoot, 'c');
  const resultFile = path.join(tempRoot, 'r.json');
  fs.mkdirSync(installedExtensionsDir, { recursive: true });
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });

  try {
    const fixture = prepareFixture(tempRoot);
    const vscodeExecutable = options.executable
      ?? (await downloadAndUnzipVSCode({ version: options.version, cachePath: path.join(ROOT, '.cache', 'vscode-test') }));
    const cliPlatform = process.platform === 'win32'
      ? (process.arch === 'arm64' ? 'win32-arm64-archive' : 'win32-x64-archive')
      : undefined;
    const cliExecutable = options.cli
      ?? resolveCliPathFromVSCodeExecutablePath(vscodeExecutable, cliPlatform as any);
    const env = sanitizedEnvironment(tempRoot, {
      GOHTML_CACHE_DIR: cacheDir,
      GOHTML_VSCODE_TEST_FIXTURE: fixture,
      GOHTML_VSCODE_TEST_VERSION: version,
      GOHTML_VSCODE_TEST_RESULT: resultFile,
    });

    const installProfileArgs = [`--extensions-dir=${installedExtensionsDir}`, `--user-data-dir=${userDataDir}`];
    runCli(cliExecutable, [...installProfileArgs, '--install-extension', vsix, '--force'], ROOT, env);
    const installed = runCli(cliExecutable, [...installProfileArgs, '--list-extensions', '--show-versions'], ROOT, env);
    if (!installed.includes(`asimmons91.gohtml-lsp@${version}`)) {
      throw new Error(`VSIX install did not register asimmons91.gohtml-lsp@${version}:\n${installed}`);
    }
    // Reinstall/upgrade path is idempotent with --force.
    runCli(cliExecutable, [...installProfileArgs, '--install-extension', vsix, '--force'], ROOT, env);
    const extractedDir = path.join(tempRoot, 'x');
    extractZip(vsix, extractedDir);
    const extractedManifest = path.join(extractedDir, 'extension', 'package.json');
    if (!fs.existsSync(extractedManifest)) {
      throw new Error(`VSIX extraction did not produce extension/package.json in ${extractedDir}`);
    }
    // Keep the VSIX installed in installedExtensionsDir and launch the test
    // host with a minimal test-runner development extension. This exercises
    // the actually installed VSIX extension rather than a development copy.
    const testRunnerDir = path.join(tempRoot, 'tr');
    fs.mkdirSync(testRunnerDir, { recursive: true });
    fs.writeFileSync(
      path.join(testRunnerDir, 'package.json'),
      `${JSON.stringify({
        name: 'gohtml-lsp-vscode-test-runner',
        publisher: 'gohtml-lsp-tests',
        displayName: 'Gohtml VS Code Test Runner',
        version: '0.0.1',
        engines: { vscode: '^1.91.0' },
        main: './extension.js',
        activationEvents: [],
      }, null, 2)}\n`,
    );
    fs.writeFileSync(path.join(testRunnerDir, 'extension.js'), "'use strict';\nexports.activate = () => {};\nexports.deactivate = () => {};\n");
    const suitePath = path.join(ROOT, 'packages', 'vscode', 'test', 'integration', 'suite.cjs');
    const launchArgs = [
      fixture,
      '--no-sandbox',
      '--disable-gpu-sandbox',
      '--disable-gpu',
      '--disable-updates',
      '--skip-welcome',
      '--skip-release-notes',
      '--no-cached-data',
      '--disable-workspace-trust',
      `--extensions-dir=${installedExtensionsDir}`,
      `--user-data-dir=${runUserDataDir}`,
      `--extensionDevelopmentPath=${testRunnerDir}`,
      `--extensionTestsPath=${suitePath}`,
    ];
    if (process.env.GOHTML_VSCODE_HEADLESS === '1' && process.platform === 'linux' && supportsOzoneHeadless(options.version)) {
      launchArgs.unshift('--ozone-platform=headless');
    }
    const timeoutMs = Number(process.env.GOHTML_VSCODE_TEST_TIMEOUT_MS ?? 180_000);
    let timedOut = false;
    const childOutput: string[] = [];
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      const child = spawn(vscodeExecutable, launchArgs, {
        cwd: ROOT,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const timer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, timeoutMs);
      timer.unref?.();
      const capture = (chunk: string): void => {
        childOutput.push(chunk);
        if (childOutput.length > 400) childOutput.splice(0, childOutput.length - 200);
      };
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        capture(chunk);
        if (process.env.GOHTML_VSCODE_TEST_VERBOSE) process.stdout.write(`[vscode-test] ${chunk}`);
      });
      child.stderr.on('data', (chunk: string) => {
        capture(chunk);
        if (process.env.GOHTML_VSCODE_TEST_VERBOSE) process.stderr.write(`[vscode-test] ${chunk}`);
      });
      child.on('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.on('exit', (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });
    if (exitCode !== 0 || timedOut) {
      const resultText = fs.existsSync(resultFile) ? fs.readFileSync(resultFile, 'utf8') : '(no result file)';
      const outputTail = childOutput.join('').slice(-8000);
      const logTail = collectLogTail(tempRoot);
      throw new Error(
        `VS Code integration test exited with ${String(exitCode)}${timedOut ? ` (timed out after ${timeoutMs}ms)` : ''}\n${resultText}\n--- VS Code output tail ---\n${outputTail}\n--- VS Code logs tail ---\n${logTail}`,
      );
    }
    if (!fs.existsSync(resultFile)) throw new Error('integration test exited without writing result.json');
    const summary = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
    if (!summary.ok) throw new Error(`integration suite reported failure: ${JSON.stringify(summary)}`);

    // Verify manual uninstall removes the installed extension after smoke testing it.
    runCli(cliExecutable, [...installProfileArgs, '--uninstall-extension', 'asimmons91.gohtml-lsp'], ROOT, env);
    const afterUninstall = runCli(cliExecutable, [...installProfileArgs, '--list-extensions', '--show-versions'], ROOT, env);
    if (afterUninstall.includes('asimmons91.gohtml-lsp')) {
      throw new Error(`extension still listed after uninstall:\n${afterUninstall}`);
    }

    const result = {
      integration: 'ok',
      vscodeVersion: options.version,
      vsix: path.basename(vsix),
      checks: summary.checks,
    };
    console.log(JSON.stringify(result));
  } finally {
    if (!options.keepTemp) fs.rmSync(tempRoot, { recursive: true, force: true });
    else console.error(`kept integration temp directory: ${tempRoot}`);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exit(1);
});
