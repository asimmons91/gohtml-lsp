import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ConfigManager,
  DEFAULT_CONFIG,
  configAllowsExtension,
  loadProjectConfigFile,
  parseCliArgs,
  parseConfigObject,
  resolveConfig,
  toProjectSettings,
  type GohtmlConfig,
} from '../src/config/index';

test('defaults match the Phase 1 config contract', () => {
  assert.deepEqual(DEFAULT_CONFIG.templateExtensions, ['.gotmpl', '.gohtml', '.tmpl']);
  assert.equal(DEFAULT_CONFIG.format.enabled, false);
  assert.equal(DEFAULT_CONFIG.format.prettier, false);
  assert.equal(DEFAULT_CONFIG.diagnostics.undefined, 'warning');
  assert.equal(configAllowsExtension(DEFAULT_CONFIG, '/p/index.html'), false);
  assert.equal(configAllowsExtension(DEFAULT_CONFIG, '/p/index.gotmpl'), true);
  assert.equal(configAllowsExtension(DEFAULT_CONFIG, '/p/index.gohtml'), true);
  assert.equal(configAllowsExtension(DEFAULT_CONFIG, '/p/index.tmpl'), true);
});

test('parseConfigObject validates every field and records unknown keys', () => {
  const result = parseConfigObject(
    {
      templateRoots: ['templates', 'views'],
      templateExtensions: ['html', '.gotmpl', 'gohtml'],
      exclude: ['**/vendor/**'],
      templateSets: [{ files: ['a.html'], dataType: 'main.PageData' }, { files: ['b.html'] }],
      dataTypes: { 'c.html': 'main.C' },
      tsconfig: 'tsconfig.app.json',
      format: { enabled: true, prettier: true, tabWidth: 4, useTabs: true },
      diagnostics: { undefined: 'error' },
      go: { buildTags: ['integration'] },
      helper: { path: '/tmp/helper', timeoutMs: 2500 },
      mystery: true,
    },
    'test',
  );
  assert.deepEqual(result.issues.filter((i) => i.level === 'warning').map((i) => i.message), [
    'test: unknown field "mystery" ignored',
  ]);
  assert.deepEqual(result.issues.filter((i) => i.level === 'error'), []);
  assert.deepEqual(result.config.templateExtensions, ['.html', '.gotmpl', '.gohtml']);
  assert.deepEqual(result.config.templateRoots, ['templates', 'views']);
  assert.equal(result.config.templateSets?.length, 2);
  assert.equal(result.config.templateSets?.[0].dataType, 'main.PageData');
  assert.deepEqual(result.config.dataTypes, { 'c.html': 'main.C' });
  assert.equal(result.config.tsconfig, 'tsconfig.app.json');
  assert.deepEqual(result.config.format, { enabled: true, prettier: true, tabWidth: 4, useTabs: true });
  assert.deepEqual(result.config.diagnostics, { undefined: 'error' });
  assert.deepEqual(result.config.go, { buildTags: ['integration'] });
  assert.deepEqual(result.config.helper, { path: '/tmp/helper', timeoutMs: 2500 });

  const invalid = parseConfigObject(
    {
      templateRoots: 'nope',
      templateExtensions: ['.gotmpl', 3],
      templateSets: 'bad',
      dataTypes: { a: 1 },
      tsconfig: 42,
      format: { enabled: 'yes', tabWidth: 0, bogus: true },
      diagnostics: { undefined: 'panic', bogus: true },
      go: { buildTags: 'x', bogus: true },
      helper: { path: '', timeoutMs: -1, bogus: true },
    },
    'bad',
  );
  assert.ok(invalid.issues.some((i) => i.level === 'error' && i.message.includes('templateRoots')));
  assert.ok(invalid.issues.some((i) => i.level === 'error' && i.message.includes('templateExtensions')));
  assert.ok(invalid.issues.some((i) => i.level === 'error' && i.message.includes('diagnostics.undefined')));
  assert.ok(invalid.issues.some((i) => i.level === 'warning' && i.message.includes('bogus')));
  // Invalid fields are dropped rather than crashing.
  assert.equal(invalid.config.templateRoots, undefined);
  assert.equal(invalid.config.dataTypes, undefined);
  assert.equal(invalid.config.tsconfig, undefined);
});

test('config precedence and deep merge', () => {
  const resolved = resolveConfig({
    workspaceSettings: {
      templateExtensions: ['.html'],
      format: { enabled: true },
      diagnostics: { undefined: 'error' },
    },
    projectFile: {
      config: {
        templateExtensions: ['.tmpl'],
        format: { prettier: true, tabWidth: 4 },
      },
      issues: [],
    },
    initOptions: {
      templateExtensions: ['.gohtml'],
      format: { useTabs: true },
    },
    cli: {
      templateExtensions: ['.gotmpl'],
      format: { enabled: false },
    },
  });
  assert.deepEqual(resolved.config.templateExtensions, ['.gotmpl']);
  assert.deepEqual(resolved.config.format, { enabled: false, prettier: true, tabWidth: 4, useTabs: true });
  assert.deepEqual(resolved.config.diagnostics, { undefined: 'error', escaping: 'warning' });
  // initOptions may be undefined / non-object without crashing.
  const fallback = resolveConfig({ workspaceSettings: null, initOptions: undefined });
  assert.deepEqual(fallback.config, DEFAULT_CONFIG);
});

test('project file loading handles missing, valid, and malformed files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gohtml-config-'));
  const missing = loadProjectConfigFile(dir);
  assert.deepEqual(missing.config, {});
  assert.deepEqual(missing.issues, []);

  fs.writeFileSync(path.join(dir, '.gohtml-lsp.json'), JSON.stringify({ format: { enabled: true }, templateExtensions: ['.html'] }));
  const loaded = loadProjectConfigFile(dir);
  assert.equal(loaded.file, path.join(dir, '.gohtml-lsp.json'));
  assert.equal(loaded.config.format?.enabled, true);
  assert.deepEqual(loaded.config.templateExtensions, ['.html']);

  fs.writeFileSync(path.join(dir, '.gohtml-lsp.json'), '{ not json');
  const malformed = loadProjectConfigFile(dir);
  assert.equal(malformed.issues.length, 1);
  assert.equal(malformed.issues[0].level, 'error');
  assert.deepEqual(malformed.config, {});
});

test('ConfigManager reloads project file and keeps precedence', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gohtml-config-mgr-'));
  fs.writeFileSync(path.join(dir, '.gohtml-lsp.json'), JSON.stringify({
    templateExtensions: ['.tmpl'],
    format: { enabled: true },
    diagnostics: { undefined: 'error' },
  }));
  const manager = new ConfigManager({ rootPath: dir, workspaceSettings: { templateExtensions: ['.html'], format: { prettier: true } } });
  assert.deepEqual(manager.config.templateExtensions, ['.tmpl']);
  assert.equal(manager.config.format.enabled, true);
  assert.equal(manager.config.format.prettier, true);
  assert.equal(manager.config.diagnostics.undefined, 'error');
  const settings = toProjectSettings(manager.config);
  assert.deepEqual(settings.templateExtensions, ['.tmpl']);
  assert.equal(settings.undefinedDiagnosticSeverity, 'error');

  // A higher-precedence init option still wins after reload.
  const withInit = new ConfigManager({ rootPath: dir, initOptions: { format: { enabled: false } } });
  assert.equal(withInit.config.format.enabled, false);
  fs.writeFileSync(path.join(dir, '.gohtml-lsp.json'), JSON.stringify({ format: { enabled: true, tabWidth: 8 } }));
  const reloaded = manager.reload();
  assert.equal(reloaded.config.format.tabWidth, 8);
  assert.equal(reloaded.config.format.enabled, true);
  assert.equal(reloaded.projectFile, path.join(dir, '.gohtml-lsp.json'));
});

test('CLI parsing understands stdio, config, help, version, and plugin/helper flags', () => {
  assert.deepEqual(parseCliArgs(['--stdio']), {
    configPath: undefined,
    help: false,
    version: false,
    extractPlugin: undefined,
    force: false,
    printHelperPath: false,
    printManifest: false,
  });
  assert.equal(parseCliArgs(['--config', 'x.json']).configPath, 'x.json');
  assert.equal(parseCliArgs(['--config=y.json']).configPath, 'y.json');
  const help = parseCliArgs(['--help']);
  assert.equal(help.help, true);
  const version = parseCliArgs(['--version']);
  assert.equal(version.version, true);
  assert.equal(parseCliArgs(['--extract-plugin', '/tmp/plugin']).extractPlugin, '/tmp/plugin');
  assert.equal(parseCliArgs(['--extract-plugin=/tmp/plugin', '--force']).force, true);
  const optionBeforeDir = parseCliArgs(['--extract-plugin', '--force', '/tmp/plugin']);
  assert.equal(optionBeforeDir.extractPlugin, '');
  assert.equal(optionBeforeDir.force, true);
  const optionAfterFlag = parseCliArgs(['--extract-plugin', '--config', 'x.json']);
  assert.equal(optionAfterFlag.extractPlugin, '');
  assert.equal(optionAfterFlag.configPath, 'x.json');
  assert.equal(parseCliArgs(['--extract-plugin=-leading-dash', '--force']).extractPlugin, '-leading-dash');
  assert.equal(parseCliArgs(['--print-helper-path']).printHelperPath, true);
  assert.equal(parseCliArgs(['--print-manifest']).printManifest, true);
});

// Compile-time guard that the public type stays usable.
const _config: GohtmlConfig = DEFAULT_CONFIG;
void _config;

test('Phase 2 delimiters and adapter config validation and precedence', () => {
  const valid = parseConfigObject(
    {
      delimiters: { left: '[[', right: ']]' },
      adapters: {
        gin: { templateRoots: ['templates'], dataType: 'main.PageData', disabled: true },
        hugo: { layoutDirs: ['layouts'], unknown: true },
      },
      templateSets: [{ files: ['a.html'], delimiters: { left: '<<', right: '>>' } }],
      diagnostics: { undefined: 'warning', escaping: 'error' },
    },
    'phase2',
  );
  assert.deepEqual(valid.config.delimiters, { left: '[[', right: ']]' });
  assert.deepEqual(valid.config.adapters?.gin, {
    disabled: true,
    templateRoots: ['templates'],
    dataType: 'main.PageData',
  });
  assert.deepEqual(valid.config.templateSets?.[0].delimiters, { left: '<<', right: '>>' });
  assert.equal(valid.config.diagnostics?.escaping, 'error');
  assert.ok(valid.issues.some((i) => i.level === 'warning' && i.message.includes('hugo: unknown field "unknown"')));

  const invalid = parseConfigObject(
    {
      delimiters: { left: '[[', right: '[[' },
      adapters: { nope: {} },
      templateSets: [{ files: ['a.html'], delimiters: { left: '', right: '}}' } }],
      diagnostics: { escaping: 'panic' },
    },
    'bad',
  );
  assert.equal(invalid.config.delimiters, undefined);
  assert.ok(invalid.issues.some((i) => i.level === 'error' && i.message.includes('delimiters')));
  assert.ok(invalid.issues.some((i) => i.level === 'warning' && i.message.includes('unknown adapter "nope"')));
  assert.ok(invalid.issues.some((i) => i.level === 'error' && i.message.includes('templateSets[0].delimiters')));
  assert.ok(invalid.issues.some((i) => i.level === 'error' && i.message.includes('diagnostics.escaping')));
  assert.equal(invalid.config.templateSets?.[0].delimiters, undefined);

  const resolved = resolveConfig({
    projectFile: {
      config: { delimiters: { left: '[[', right: ']]' }, adapters: { gin: { templateRoots: ['templates'] } } },
      issues: [],
    },
    initOptions: { delimiters: { left: '<<', right: '>>' } },
    cli: { delimiters: { left: '((', right: '))' } },
  });
  assert.deepEqual(resolved.config.delimiters, { left: '((', right: '))' });
  assert.deepEqual(resolved.config.adapters.gin.templateRoots, ['templates']);
  const settings = toProjectSettings(resolved.config);
  assert.deepEqual(settings.delimiters, { left: '((', right: '))' });
  assert.equal(settings.adapters?.gin?.templateRoots?.[0], 'templates');
  assert.equal(settings.escapingDiagnosticSeverity, 'warning');
});
