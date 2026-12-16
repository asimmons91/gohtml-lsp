'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');

const EXTENSION_ID = 'asimmons91.gohtml-lsp';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(label, fn, timeoutMs = 30_000, intervalMs = 200) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await fn();
      if (last) return last;
    } catch (error) {
      last = error;
    }
    await sleep(intervalMs);
  }
  throw new Error(`timed out waiting for ${label}; last=${last instanceof Error ? last.stack ?? last.message : JSON.stringify(last)}`);
}

function positionFor(text, needle, extra = 0) {
  const offset = text.indexOf(needle);
  assert.ok(offset >= 0, `needle not found: ${needle}`);
  const before = text.slice(0, offset + needle.length + extra);
  const lines = before.split('\n');
  return new vscode.Position(lines.length - 1, lines[lines.length - 1].length);
}

function locationPath(location) {
  const uri = location.targetUri ?? location.uri ?? location.target?.uri;
  return uri ? uri.fsPath ?? uri.path : '';
}

async function openDocument(file) {
  const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
  await vscode.window.showTextDocument(document, { preview: false });
  return document;
}

async function completionLabels(uri, position, timeoutMs = 30_000) {
  const list = await waitFor(
    `completion at ${position.line}:${position.character}`,
    async () => {
      const result = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', uri, position);
      const items = result?.items ?? result ?? [];
      const labels = items.map((item) => (typeof item.label === 'string' ? item.label : item.label?.label));
      const match = items.find((item) => (typeof item.label === 'string' ? item.label : item.label?.label) === 'Email');
      // Require the Go field completion (not a generic word-based suggestion).
      if (!match) throw new Error(`completion missing Email at ${position.line}:${position.character}: ${JSON.stringify(labels.slice(0, 30))}`);
      if (match.kind !== vscode.CompletionItemKind.Field) {
        throw new Error(`Email completion kind=${String(match.kind)} detail=${JSON.stringify(match.detail)} expected=${String(vscode.CompletionItemKind.Field)}`);
      }
      return labels;
    },
    timeoutMs,
    250,
  );
  return list;
}

async function writeJson(file, value) {
  const data = Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await vscode.workspace.fs.writeFile(vscode.Uri.file(file), data);
}

async function run() {
  const fixture = process.env.GOHTML_VSCODE_TEST_FIXTURE;
  const expectedVersion = process.env.GOHTML_VSCODE_TEST_VERSION;
  const resultFile = process.env.GOHTML_VSCODE_TEST_RESULT;
  assert.ok(fixture, 'GOHTML_VSCODE_TEST_FIXTURE is required');
  assert.ok(expectedVersion, 'GOHTML_VSCODE_TEST_VERSION is required');
  const summary = { extensionId: EXTENSION_ID, version: expectedVersion, checks: {} };
  try {
    const extension = vscode.extensions.getExtension(EXTENSION_ID);
    assert.ok(extension, `installed extension ${EXTENSION_ID} not found`);
    assert.equal(extension.packageJSON.version, expectedVersion);
    await extension.activate();
    assert.equal(extension.isActive, true);
    summary.checks.activated = true;

    const pagePath = path.join(fixture, 'page.gotmpl');
    const pageText = fs.readFileSync(pagePath, 'utf8');
    const page = await openDocument(pagePath);
    assert.equal(page.languageId, 'gotmpl');
    summary.checks.language = true;

    const completionPos = positionFor(pageText, '{{.User.}}', -2);
    const labels = await completionLabels(page.uri, completionPos);
    assert.ok(labels.includes('Email'), `completion missing Email: ${JSON.stringify(labels.slice(0, 20))}`);
    summary.checks.completion = true;

    const hoverPos = positionFor(pageText, '.User.Email', -2);
    const hovers = await waitFor(
      'hover',
      async () => {
        const results = await vscode.commands.executeCommand('vscode.executeHoverProvider', page.uri, hoverPos);
        if (!results || results.length === 0) {
          throw new Error(`hover returned no results at ${hoverPos.line}:${hoverPos.character} (language=${page.languageId})`);
        }
        const flatten = (contents) => Array.isArray(contents) ? contents : contents ? [contents] : [];
        const text = results
          .flatMap((hover) => flatten(hover.contents))
          .map((content) => (typeof content === 'string' ? content : content && typeof content === 'object' ? content.value ?? '' : ''))
          .join('\n');
        if (!text.includes('Email')) {
          throw new Error(`hover missing Email at ${hoverPos.line}:${hoverPos.character}: ${JSON.stringify(text).slice(0, 1000)}`);
        }
        return results;
      },
      30_000,
    );
    assert.ok(hovers && hovers.length > 0);
    summary.checks.hover = true;

    const definitions = await waitFor(
      'definition',
      async () => {
        const results = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', page.uri, hoverPos);
        const list = Array.isArray(results) ? results : results ? [results] : [];
        return list.some((location) => locationPath(location).endsWith('main.go')) ? list : undefined;
      },
      30_000,
    );
    assert.ok(definitions.length > 0);
    summary.checks.definition = true;

    const symbols = await waitFor(
      'document symbols',
      async () => {
        const results = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', page.uri);
        return Array.isArray(results) && results.length > 0 ? results : undefined;
      },
      30_000,
    );
    assert.ok(symbols.length > 0);
    summary.checks.symbols = true;

    const brokenPath = path.join(fixture, 'broken.gotmpl');
    fs.writeFileSync(brokenPath, '<h1>{{.User.Name}</h1>\n');
    const broken = await openDocument(brokenPath);
    const diagnostics = await waitFor(
      'template parse diagnostic',
      async () => {
        const current = vscode.languages.getDiagnostics(broken.uri);
        const found = current.find((diagnostic) => String(diagnostic.code) === 'template/parse');
        return found ? current : undefined;
      },
      30_000,
    );
    assert.ok(diagnostics.some((diagnostic) => String(diagnostic.code) === 'template/parse'));
    summary.checks.diagnostics = true;

    const formatPath = path.join(fixture, 'format.gotmpl');
    const formatText = fs.readFileSync(formatPath, 'utf8');
    const formatDoc = await openDocument(formatPath);
    const noEdits = await vscode.commands.executeCommand('vscode.executeFormatDocumentProvider', formatDoc.uri, {
      tabSize: 2,
      insertSpaces: true,
    });
    assert.ok(!noEdits || noEdits.length === 0, `formatting should be a no-op by default: ${JSON.stringify(noEdits)}`);
    summary.checks.formatNoop = true;

    const otherHtml = await openDocument(path.join(fixture, 'other.html'));
    assert.equal(otherHtml.languageId, 'html', 'unmapped .html must keep the built-in html language');
    const optInHtmlPath = path.join(fixture, 'html-opt', 'page.html');
    const optInHtmlText = fs.readFileSync(optInHtmlPath, 'utf8');
    const optInHtml = await openDocument(optInHtmlPath);
    assert.equal(optInHtml.languageId, 'gotmpl', 'workspace files.associations must map html-opt/*.html to gotmpl');
    await completionLabels(optInHtml.uri, positionFor(optInHtmlText, '{{.User.}}', -2));
    summary.checks.htmlOptIn = true;

    // Opt-in formatting through live project config reload.
    const configPath = path.join(fixture, '.gohtml-lsp.json');
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    config.format = { ...(config.format ?? {}), enabled: true };
    await writeJson(configPath, config);
    const enabledEdits = await waitFor(
      'formatting enabled via project config',
      async () => {
        const edits = await vscode.commands.executeCommand('vscode.executeFormatDocumentProvider', formatDoc.uri, {
          tabSize: 2,
          insertSpaces: true,
        });
        return Array.isArray(edits) && edits.length > 0 ? edits : undefined;
      },
      20_000,
      400,
    );
    assert.ok(enabledEdits.length > 0);
    assert.ok(formatText.includes('{{if .Active}}'));
    summary.checks.formatOptIn = true;

    await vscode.commands.executeCommand('gohtmlLsp.showManifest');
    await vscode.commands.executeCommand('gohtmlLsp.checkSetup');
    summary.checks.commands = true;

    // Settings changes restart the language client; the extension must remain functional.
    await vscode.workspace.getConfiguration('gohtmlLsp').update('trace.server', 'verbose', vscode.ConfigurationTarget.Workspace);
    await sleep(1000);
    await completionLabels(page.uri, completionPos);
    summary.checks.settingsRestart = true;

    const cacheDir = process.env.GOHTML_CACHE_DIR;
    if (cacheDir) {
      const helpers = [];
      const walk = (dir) => {
        if (!fs.existsSync(dir)) return;
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) walk(full);
          else if (entry.name === 'gohtml-go-helper' || entry.name === 'gohtml-go-helper.exe') helpers.push(full);
        }
      };
      walk(cacheDir);
      assert.ok(helpers.length > 0, `embedded helper was not extracted under GOHTML_CACHE_DIR ${cacheDir}`);
      summary.checks.helperCache = true;
      summary.helperPath = helpers[0];
    }

    summary.ok = true;
    if (resultFile) fs.writeFileSync(resultFile, JSON.stringify(summary, null, 2));
    console.log(JSON.stringify(summary));
  } catch (error) {
    summary.ok = false;
    summary.error = error instanceof Error ? error.stack ?? error.message : String(error);
    if (resultFile) fs.writeFileSync(resultFile, JSON.stringify(summary, null, 2));
    throw error;
  }
}

module.exports = { run };
