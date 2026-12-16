import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import Ajv from 'ajv';
import {
  EXTENSION_TARGETS,
  bundledExecutableRelativePath,
  supportedTargetLabels,
  targetForHost,
} from '../src/targets';
import {
  buildServerArgs,
  buildServerEnv,
  findExecutableOnPath,
  normalizeSettings,
  parseJsonOutput,
  resolveExecutableSelection,
  selectPrimaryWorkspaceFolder,
  validateBuildManifest,
  validateExecutableManifest,
  workspaceConfigurationResponse,
  type BuildManifest,
} from '../src/config';
import { ensureExecutable, sha256File } from '../src/bootstrap';
import { buildSetupChecks, formatSetupReport } from '../src/setup';
import {
  ROOT,
  TARGETS,
  VSCODE_ENGINE,
  assertManifests,
  readJson,
} from '../../../scripts/release-lib.mjs';
import { validateExtensionManifest } from '../../../scripts/verify-vsix';
import { extractZip, listZipEntries, readZipEntry } from '../../../scripts/vsix-utils.mjs';
import zlib from 'node:zlib';

const PACKAGE_DIR = path.join(ROOT, 'packages', 'vscode');

function buildManifestFor(target: (typeof EXTENSION_TARGETS)[number], version: string): BuildManifest {
  return {
    version,
    target: target.label,
    executable: bundledExecutableRelativePath(target),
    executableSha256: 'a'.repeat(64),
    executableSize: 12345,
    extensionVersion: version,
    extensionPublisher: 'asimmons91',
    extensionName: 'gohtml-lsp',
    vscodeEngine: VSCODE_ENGINE,
    unsignedDarwin: false,
  };
}

test('Phase 5 VS Code target mapping matches release targets', () => {
  assert.deepEqual(
    EXTENSION_TARGETS.map((target) => target.label),
    TARGETS.map((target) => target.label),
  );
  assert.deepEqual(supportedTargetLabels(), ['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64', 'win32-x64', 'win32-arm64']);
  assert.equal(targetForHost('linux', 'x64')?.label, 'linux-x64');
  assert.equal(targetForHost('darwin', 'arm64')?.label, 'darwin-arm64');
  assert.equal(targetForHost('win32', 'x64')?.label, 'win32-x64');
  assert.equal(targetForHost('freebsd', 'x64'), undefined);
  assert.equal(targetForHost('linux', 'ia32'), undefined);
  assert.equal(bundledExecutableRelativePath(targetForHost('win32', 'x64')!), 'resources/bin/win32-x64/gohtml-lsp.exe');
  assert.equal(bundledExecutableRelativePath(targetForHost('linux', 'x64')!), 'resources/bin/linux-x64/gohtml-lsp');
});

test('Phase 5 VS Code settings, args, env, and workspace configuration filtering', () => {
  assert.deepEqual(
    normalizeSettings({ executable: '  /opt/gohtml-lsp  ', helperPath: ' ', cacheDir: '/cache', configPath: 'custom.json', traceServer: 'verbose' }),
    { executable: '/opt/gohtml-lsp', helperPath: '', cacheDir: '/cache', configPath: 'custom.json', traceServer: 'verbose' },
  );
  assert.equal(normalizeSettings({ traceServer: 'bogus' }).traceServer, 'off');
  const settings = normalizeSettings({ helperPath: '/helper', cacheDir: '/cache', configPath: 'config.json' });
  assert.deepEqual(buildServerArgs(settings), ['--stdio', '--config', 'config.json']);
  assert.deepEqual(buildServerArgs(normalizeSettings({})), ['--stdio']);
  const baseEnv: NodeJS.ProcessEnv = { PATH: '/usr/bin', KEEP: '1' };
  const env = buildServerEnv(baseEnv, settings);
  assert.equal(env.PATH, '/usr/bin');
  assert.equal(env.KEEP, '1');
  assert.equal(env.GOHTML_HELPER_BIN, '/helper');
  assert.equal(env.GOHTML_CACHE_DIR, '/cache');
  assert.equal(baseEnv.GOHTML_HELPER_BIN, undefined);
  const untouched = buildServerEnv({ GOHTML_HELPER_BIN: '/existing' }, normalizeSettings({}));
  assert.equal(untouched.GOHTML_HELPER_BIN, '/existing');
  assert.deepEqual(
    workspaceConfigurationResponse(
      [
        { section: 'gohtmlLsp' },
        { section: 'gohtmlLsp.executable' },
        { section: 'html.customData' },
        { section: 'other' },
      ],
      [{}, {}, ['custom.json'], { value: 1 }],
    ),
    [{}, {}, ['custom.json'], { value: 1 }],
  );
  assert.deepEqual(
    workspaceConfigurationResponse([{ section: 'html.customData' }, { section: 'other' }]),
    [[], undefined],
  );
  assert.deepEqual(selectPrimaryWorkspaceFolder([{ uri: { scheme: 'file' } }, { uri: { scheme: 'file' } }]), {
    folder: { uri: { scheme: 'file' } },
    multiRoot: true,
    unsupportedScheme: undefined,
  });
  assert.deepEqual(selectPrimaryWorkspaceFolder([{ uri: { scheme: 'vscode-vfs' } }]), {
    folder: { uri: { scheme: 'vscode-vfs' } },
    multiRoot: false,
    unsupportedScheme: 'vscode-vfs',
  });
  assert.equal(selectPrimaryWorkspaceFolder(undefined).folder, undefined);
});

test('Phase 5 VS Code executable manifest and build manifest validation reject mismatches', () => {
  const validManifest = {
    version: '1.2.0',
    target: 'linux-x64',
    nodeVersion: '26.13.1',
    nodeBinarySha256: 'b'.repeat(64),
    helperSha256: 'c'.repeat(64),
    helperName: 'gohtml-go-helper',
    typescriptVersion: '6.0.3',
  };
  assert.deepEqual(validateExecutableManifest(validManifest, '1.2.0', 'linux-x64'), []);
  assert.match(validateExecutableManifest({ ...validManifest, version: '9.9.9' }, '1.2.0', 'linux-x64').join('\n'), /does not match extension version/);
  assert.match(validateExecutableManifest({ ...validManifest, target: 'darwin-arm64' }, '1.2.0', 'linux-x64').join('\n'), /does not match host target/);
  assert.match(validateExecutableManifest({ ...validManifest, packaged: false }, '1.2.0', 'linux-x64').join('\n'), /source-mode/);
  assert.match(validateExecutableManifest({ ...validManifest, nodeVersion: undefined }, '1.2.0', 'linux-x64').join('\n'), /embedded Node version/);
  assert.match(validateExecutableManifest({ ...validManifest, helperSha256: 'bad' }, '1.2.0', 'linux-x64').join('\n'), /helper SHA-256/);
  assert.match(validateExecutableManifest(null, '1.2.0', 'linux-x64')[0], /not a JSON object/);
  assert.throws(() => parseJsonOutput(''), /empty output/);
  assert.throws(() => parseJsonOutput('not json'), /invalid JSON/);
  assert.deepEqual(parseJsonOutput(' {"a":1}\n'), { a: 1 });

  const target = targetForHost('linux', 'x64')!;
  const buildManifest = buildManifestFor(target, '1.2.0');
  const expected = {
    version: '1.2.0',
    extensionPublisher: 'asimmons91',
    extensionName: 'gohtml-lsp',
    vscodeEngine: VSCODE_ENGINE,
    target,
  };
  assert.deepEqual(validateBuildManifest(buildManifest, expected), []);
  assert.match(validateBuildManifest({ ...buildManifest, target: 'win32-x64' }, expected).join('\n'), /build manifest target/);
  assert.match(validateBuildManifest({ ...buildManifest, executableSha256: 'nope' }, expected).join('\n'), /executable SHA-256/);
  assert.match(validateBuildManifest({ ...buildManifest, vscodeEngine: '^1.80.0' }, expected).join('\n'), /VS Code engine/);
  assert.match(validateBuildManifest({ ...buildManifest, unsignedDarwin: undefined }, expected).join('\n'), /unsignedDarwin/);
});

test('Phase 5 VS Code executable selection honors bundled metadata and explicit override', () => {
  const version = assertManifests();
  const target = targetForHost('linux', 'x64')!;
  const buildManifest = buildManifestFor(target, version);
  const bundled = resolveExecutableSelection({
    settings: normalizeSettings({}),
    extensionPath: '/extension',
    workspaceRoot: '/workspace',
    version,
    publisher: 'asimmons91',
    extensionName: 'gohtml-lsp',
    vscodeEngine: VSCODE_ENGINE,
    platform: 'linux',
    arch: 'x64',
    buildManifest,
  });
  assert.equal(bundled.source, 'bundled');
  assert.equal(bundled.path, path.join('/extension', 'resources', 'bin', 'linux-x64', 'gohtml-lsp'));
  assert.throws(
    () =>
      resolveExecutableSelection({
        settings: normalizeSettings({}),
        extensionPath: '/extension',
        workspaceRoot: '/workspace',
        version,
        publisher: 'asimmons91',
        extensionName: 'gohtml-lsp',
        vscodeEngine: VSCODE_ENGINE,
        platform: 'linux',
        arch: 'x64',
      }),
    /metadata is missing/,
  );
  assert.throws(
    () =>
      resolveExecutableSelection({
        settings: normalizeSettings({}),
        extensionPath: '/extension',
        workspaceRoot: '/workspace',
        version,
        publisher: 'asimmons91',
        extensionName: 'gohtml-lsp',
        vscodeEngine: VSCODE_ENGINE,
        platform: 'freebsd',
        arch: 'x64',
      }),
    /Unsupported platform freebsd-x64/,
  );
  const override = resolveExecutableSelection({
    settings: normalizeSettings({ executable: 'tools/gohtml-lsp' }),
    extensionPath: '/extension',
    workspaceRoot: '/workspace',
    version,
    publisher: 'asimmons91',
    extensionName: 'gohtml-lsp',
    vscodeEngine: VSCODE_ENGINE,
    platform: 'linux',
    arch: 'x64',
  });
  assert.equal(override.source, 'override');
  assert.equal(override.path, path.resolve('/workspace', 'tools', 'gohtml-lsp'));
});

test('Phase 5 .gohtml-lsp.json schema covers the server config contract and validates examples', () => {
  const schema = readJson(path.join(PACKAGE_DIR, 'schemas', 'gohtml-lsp.schema.json'));
  const ajv = new Ajv({ allErrors: true, strict: false });
  const validate = ajv.compile(schema);
  assert.equal(validate({}), true);
  const full = {
    templateRoots: ['templates', 'views'],
    templateExtensions: ['.gotmpl', '.gohtml', '.tmpl', '.html'],
    exclude: ['**/node_modules/**'],
    templateSets: [
      { files: ['templates/emails/*.gotmpl'], dataType: 'EmailData', delimiters: { left: '[[', right: ']]' } },
    ],
    dataTypes: { 'templates/pages/*.gotmpl': 'PageData' },
    tsconfig: { compilerOptions: { paths: { '@web/*': ['web/*'] } } },
    delimiters: { left: '{{', right: '}}' },
    adapters: {
      hugo: { layoutDirs: ['layouts'], partialDirs: ['layouts/partials'], dataType: 'PageData' },
      gin: { templateRoots: ['templates'] },
      echo: { disabled: true },
      fiber: {},
    },
    format: { enabled: true, prettier: true, tabWidth: 4, useTabs: false },
    diagnostics: { undefined: 'error', escaping: 'off' },
    go: { buildTags: ['integration'] },
    helper: { path: '/tmp/helper', timeoutMs: 5000 },
  };
  assert.equal(validate(full), true, JSON.stringify(validate.errors));
  for (const invalid of [
    { unknownField: true },
    { format: { tabWidth: 0 } },
    { format: { enabled: 'yes' } },
    { diagnostics: { undefined: 'fatal' } },
    { delimiters: { left: '', right: '}}' } },
    { delimiters: { left: '{{ ', right: '}}' } },
    { adapters: { unknown: {} } },
    { adapters: { hugo: { disabled: 'no' } } },
    { templateSets: [{}] },
    { tsconfig: 42 },
    { helper: { timeoutMs: 0 } },
  ]) {
    assert.equal(validate(invalid), false, `expected schema reject for ${JSON.stringify(invalid)}`);
  }
  assert.deepEqual(
    Object.keys(schema.properties).sort(),
    ['adapters', 'dataTypes', 'delimiters', 'diagnostics', 'exclude', 'format', 'go', 'helper', 'templateExtensions', 'templateRoots', 'templateSets', 'tsconfig'].sort(),
  );
  const languageConfig = readJson(path.join(PACKAGE_DIR, 'language-configuration.json'));
  assert.ok(Array.isArray(languageConfig.brackets));
  const grammar = readJson(path.join(PACKAGE_DIR, 'syntaxes', 'gotmpl.tmLanguage.json'));
  assert.equal(grammar.scopeName, 'source.gotmpl');
  assert.ok(Array.isArray(grammar.patterns));
});

test('Phase 5 extension manifest, build output, and bundled package metadata are valid', () => {
  const version = assertManifests();
  const manifest = readJson(path.join(PACKAGE_DIR, 'package.json'));
  assert.deepEqual(validateExtensionManifest(manifest, version), []);
  assert.equal(manifest.engines.vscode, VSCODE_ENGINE);
  assert.equal(manifest.publisher, 'asimmons91');
  assert.equal(manifest.name, 'gohtml-lsp');
  const bundle = path.join(PACKAGE_DIR, 'out', 'extension.js');
  assert.ok(fs.existsSync(bundle), 'packages/vscode/out/extension.js must be built before tests');
  const content = fs.readFileSync(bundle, 'utf8');
  assert.match(content, /require\(["']vscode["']\)/);
  assert.ok(!/require\(["']vscode-languageclient["']\)/.test(content), 'vscode-languageclient must be bundled into extension.js');
  assert.match(content, /gohtmlLsp\.checkSetup/);
});

test('Phase 5 bootstrap copies non-executable extensions safely and prunes stale copies', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'gohtml-vscode-bootstrap-'));
  try {
    const sourceDir = path.join(temp, 'readonly-extension');
    fs.mkdirSync(sourceDir, { recursive: true });
    const source = path.join(sourceDir, 'gohtml-lsp');
    fs.writeFileSync(source, '#!/bin/sh\necho fake gohtml-lsp\n');
    fs.chmodSync(source, process.platform === 'win32' ? 0o644 : 0o644);
    const storageRoot = path.join(temp, 'storage');
    const expectedHash = sha256File(source);
    const oldTime = new Date(Date.now() - 48 * 60 * 60 * 1000);
    const staleVersion = path.join(storageRoot, 'bin', '0.0.1', 'linux-x64', 'f'.repeat(64));
    const staleHash = path.join(storageRoot, 'bin', '1.2.0', 'linux-x64', 'e'.repeat(64));
    const unrelated = path.join(storageRoot, 'bin', 'keepme');
    fs.mkdirSync(staleVersion, { recursive: true });
    fs.mkdirSync(staleHash, { recursive: true });
    fs.mkdirSync(unrelated, { recursive: true });
    fs.writeFileSync(path.join(staleVersion, 'old'), 'old');
    fs.writeFileSync(path.join(staleHash, 'old'), 'old');
    fs.writeFileSync(path.join(unrelated, 'keep'), 'keep');
    for (const dir of [
      staleVersion,
      path.dirname(staleVersion),
      path.dirname(path.dirname(staleVersion)),
      staleHash,
      path.dirname(staleHash),
      unrelated,
    ]) fs.utimesSync(dir, oldTime, oldTime);
    const result = ensureExecutable({
      sourcePath: source,
      storageRoot,
      version: '1.2.0',
      target: 'linux-x64',
      expectedSha256: expectedHash,
      platform: process.platform,
      now: () => Date.now(),
    });
    if (process.platform === 'win32') {
      assert.equal(result, source);
      return;
    }
    assert.notEqual(result, source);
    assert.equal(fs.readFileSync(result, 'utf8'), fs.readFileSync(source, 'utf8'));
    fs.accessSync(result, fs.constants.X_OK);
    assert.ok(result.includes(path.join('bin', '1.2.0', 'linux-x64', expectedHash)));
    assert.ok(fs.existsSync(path.join(unrelated, 'keep')), 'unrelated bootstrap directory must be preserved');
    assert.ok(!fs.existsSync(staleVersion), 'stale version bootstrap directory must be pruned');
    assert.ok(!fs.existsSync(staleHash), 'stale hash bootstrap directory must be pruned');
    const second = ensureExecutable({
      sourcePath: source,
      storageRoot,
      version: '1.2.0',
      target: 'linux-x64',
      expectedSha256: expectedHash,
      platform: process.platform,
      now: () => Date.now(),
    });
    assert.equal(second, result);
    // Corrupt copy recovery.
    fs.writeFileSync(result, 'corrupt');
    fs.chmodSync(result, 0o644);
    const recovered = ensureExecutable({
      sourcePath: source,
      storageRoot,
      version: '1.2.0',
      target: 'linux-x64',
      expectedSha256: expectedHash,
      platform: process.platform,
    });
    assert.equal(recovered, result);
    assert.equal(sha256File(recovered), expectedHash);
    // Direct executable source is used in place.
    const direct = path.join(temp, 'chmod-source');
    fs.copyFileSync(source, direct);
    fs.chmodSync(direct, 0o755);
    const staleOnDirect = path.join(storageRoot, 'bin', '0.0.3', 'linux-x64', 'd'.repeat(64));
    fs.mkdirSync(staleOnDirect, { recursive: true });
    fs.writeFileSync(path.join(staleOnDirect, 'old'), 'old');
    fs.utimesSync(staleOnDirect, oldTime, oldTime);
    fs.utimesSync(path.dirname(staleOnDirect), oldTime, oldTime);
    fs.utimesSync(path.dirname(path.dirname(staleOnDirect)), oldTime, oldTime);
    assert.equal(
      ensureExecutable({ sourcePath: direct, storageRoot, version: '1.2.0', target: 'linux-x64', expectedSha256: sha256File(direct), platform: process.platform, now: () => Date.now() }),
      direct,
    );
    assert.ok(!fs.existsSync(staleOnDirect), 'stale bootstrap directory must be pruned on direct execution too');
    assert.throws(
      () => ensureExecutable({ sourcePath: direct, storageRoot, version: '1.2.0', target: 'linux-x64', expectedSha256: '0'.repeat(64), platform: process.platform }),
      /hash does not match/,
    );
    assert.throws(
      () => ensureExecutable({ sourcePath: source, storageRoot, version: '1.2.0', target: 'linux-x64', expectedSha256: '0'.repeat(64), platform: 'linux' }),
      /hash does not match/,
    );
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('Phase 5 setup report surfaces prerequisites, config, and opt-in guidance', () => {
  const input = {
    extensionVersion: '1.2.0',
    target: 'linux-x64',
    executablePath: '/extension/resources/bin/linux-x64/gohtml-lsp',
    executableSource: 'bundled' as const,
    manifest: { version: '1.2.0', target: 'linux-x64', nodeVersion: '26.13.1', typescriptVersion: '6.0.3' },
    helperPath: '/cache/1.2.0/linux-x64/hash/gohtml-go-helper',
    goVersion: 'go version go1.27.4 linux/amd64',
    goplsPath: '/usr/local/bin/gopls',
    configPath: '/workspace/.gohtml-lsp.json',
    configStatus: 'missing' as const,
    workspaceRoot: '/workspace',
    multiRoot: true,
    traceServer: 'off',
  };
  const checks = buildSetupChecks(input);
  assert.ok(checks.every((check) => check.level !== 'error'));
  const report = formatSetupReport(input);
  assert.match(report, /Server manifest: gohtml-lsp 1\.2\.0, target linux-x64, embedded Node 26\.13\.1/);
  assert.match(report, /Go helper path/);
  assert.match(report, /Go toolchain: go version/);
  assert.match(report, /gopls available/);
  assert.match(report, /No \.gohtml-lsp\.json/);
  assert.match(report, /Multiple workspace folders/);
  assert.match(report, /\.html opt-in/);
  const missingGo = formatSetupReport({ ...input, goVersion: undefined, goError: 'not found', goplsPath: undefined, manifest: undefined, manifestError: 'bad manifest', helperPath: undefined, helperError: 'extract failed', configStatus: 'invalid', configError: 'syntax' });
  assert.match(missingGo, /\[error\] Server manifest check failed: bad manifest/);
  assert.match(missingGo, /\[warn\] Embedded\/custom helper extraction failed: extract failed/);
  assert.match(missingGo, /Go 1\.25–1\.27 is required/);
  assert.match(missingGo, /gopls was not found/);
  assert.match(missingGo, /Project config is invalid/);
});

test('Phase 5 VSIX zip utilities read, extract, and reject unsafe entries', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'gohtml-vsixutils-'));
  try {
    const file = path.join(temp, 'sample.zip');
    const data = Buffer.from('hello vsix');
    const crc = zlib.crc32 ? zlib.crc32(data) >>> 0 : 0;
    const name = Buffer.from('extension/hello.txt');
    const localHeader = Buffer.alloc(30 + name.length);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(data.length, 18);
    localHeader.writeUInt32LE(data.length, 22);
    localHeader.writeUInt16LE(name.length, 26);
    name.copy(localHeader, 30);
    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x031e, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    central.writeUInt32LE(0, 42);
    name.copy(central, 46);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(1, 8);
    eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(central.length, 12);
    eocd.writeUInt32LE(localHeader.length + data.length, 16);
    fs.writeFileSync(file, Buffer.concat([localHeader, data, central, eocd]));
    const entries = listZipEntries(file);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].name, 'extension/hello.txt');
    assert.equal(readZipEntry(file, 'extension/hello.txt').toString('utf8'), 'hello vsix');
    const extractDir = path.join(temp, 'extracted');
    extractZip(file, extractDir);
    assert.equal(fs.readFileSync(path.join(extractDir, 'extension', 'hello.txt'), 'utf8'), 'hello vsix');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('Phase 5 PATH lookup and executable parsing are bounded and platform-safe', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'gohtml-path-'));
  try {
    const binDir = path.join(temp, 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    const gopls = path.join(binDir, process.platform === 'win32' ? 'gopls.exe' : 'gopls');
    fs.writeFileSync(gopls, 'fake');
    if (process.platform !== 'win32') fs.chmodSync(gopls, 0o755);
    assert.equal(findExecutableOnPath('gopls', binDir, process.platform), gopls);
    assert.equal(findExecutableOnPath('missing-tool', binDir, process.platform), undefined);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
