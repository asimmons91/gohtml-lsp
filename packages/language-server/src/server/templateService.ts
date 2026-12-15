import fs from 'node:fs';
import type {
  CodeAction,
  CompletionItem,
  CompletionList,
  Diagnostic,
  DocumentLink,
  DocumentSymbol,
  FoldingRange,
  Hover,
  LanguageServicePlugin,
  Location,
  LocationLink,
  Range,
  TextEdit,
  WorkspaceEdit,
} from '@volar/language-service';
import { URI } from 'vscode-uri';
import type { HelperClient } from '../helper/client';
import { configAllowsExtension, delimitersForFile, type ConfigManager } from '../config';
import { findActionAt, scanTemplateActions, type TemplateDelimiters } from '../template/scanner';
import { actionsPreserved, validateActionContentEdit } from '../template/sourceMap';
import { formatEmbeddedWithPrettier } from '../format/prettier';
import { TEMPLATE_LANGUAGE_ID } from './languagePlugin';

const COMPLETION_KIND: Record<string, CompletionItem['kind']> = {
  field: 5 as CompletionItem['kind'],
  method: 2 as CompletionItem['kind'],
  function: 3 as CompletionItem['kind'],
  variable: 6 as CompletionItem['kind'],
  keyword: 14 as CompletionItem['kind'],
  template: 12 as CompletionItem['kind'],
};

function canonicalUri(uri: string): string {
  try {
    return URI.parse(uri).toString();
  } catch {
    return uri;
  }
}

function sourceUriOf(context: Parameters<LanguageServicePlugin['create']>[0], documentUri: string): string {
  const decoded = context.decodeEmbeddedDocumentUri(URI.parse(documentUri));
  return (decoded ? decoded[0] : URI.parse(documentUri)).toString();
}

function localSyntaxDiagnostics(text: string, delimiters: TemplateDelimiters): Diagnostic[] {
  const actions = scanTemplateActions(text, delimiters);
  const diags: Diagnostic[] = [];
  const posAt = (offset: number) => {
    const lines = text.slice(0, offset).split('\n');
    return { line: lines.length - 1, character: lines[lines.length - 1].length };
  };
  for (const action of actions) {
    if (!action.terminated) {
      diags.push({
        range: { start: posAt(action.start), end: posAt(action.end) },
        severity: 1,
        code: 'template/parse',
        source: 'gohtml-template',
        message: 'Unterminated template action',
      });
    } else if (action.kind === 'empty') {
      diags.push({
        range: { start: posAt(action.start), end: posAt(action.start + 2) },
        severity: 1,
        code: 'template/parse',
        source: 'gohtml-template',
        message: 'Empty template action',
      });
    }
  }
  return diags;
}

function toWorkspaceEdit(edits: Array<{ uri: string; range: Range; newText: string }>): WorkspaceEdit {
  const changes: Record<string, TextEdit[]> = {};
  for (const edit of edits) {
    const uri = canonicalUri(edit.uri);
    (changes[uri] ??= []).push({ range: edit.range, newText: edit.newText });
  }
  return { changes };
}

/**
 * Volar language-service plugin that owns Go template actions: completions,
 * hover, signature help, definitions, references, rename, symbols, folding,
 * links, code actions, diagnostics, and whole-document formatting are delegated
 * to the native Go helper. Embedded HTML/CSS/TS services handle everything
 * outside actions.
 */
export function createTemplateServicePlugin(
  helper: HelperClient,
  configManager: ConfigManager,
  ensureConfigured?: () => Promise<void>,
): LanguageServicePlugin {
  const waitForHelperConfig = async (): Promise<void> => {
    if (!ensureConfigured) return;
    await Promise.race([
      ensureConfigured().catch(() => undefined),
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 250);
        timer.unref?.();
      }),
    ]);
  };
  const projectRoot = configManager.rootPath;
  const delimitersFor = (context: Parameters<LanguageServicePlugin['create']>[0], documentUri: string): TemplateDelimiters => {
    try {
      const sourceUri = sourceUriOf(context, documentUri);
      const filePath = URI.parse(sourceUri).fsPath;
      return delimitersForFile(configManager.config, filePath, projectRoot);
    } catch {
      return delimitersForFile(configManager.config, '', projectRoot);
    }
  };
  const documentAllowed = (context: Parameters<LanguageServicePlugin['create']>[0], documentUri: string): boolean => {
    const sourceUri = sourceUriOf(context, documentUri);
    try {
      const filePath = URI.parse(sourceUri).fsPath;
      return configAllowsExtension(configManager.config, filePath);
    } catch {
      return true;
    }
  };
  const readFileText = (uri: string): string | undefined => {
    try {
      const parsed = URI.parse(uri);
      if (parsed.scheme !== 'file') return undefined;
      return fs.readFileSync(parsed.fsPath, 'utf8');
    } catch {
      return undefined;
    }
  };
  const validateTemplateEdits = (
    sourceUri: string,
    edits: Array<{ uri: string; range: Range; newText: string }>,
    currentText: string,
  ): boolean => {
    for (const edit of edits) {
      if (canonicalUri(edit.uri) !== canonicalUri(sourceUri)) {
        // Never modify Go source files from template rename/code actions.
        try {
          if (URI.parse(edit.uri).fsPath.toLowerCase().endsWith('.go')) return false;
        } catch {
          // ignore malformed URI in validation; helper only emits file URIs
        }
        continue;
      }
      const text = currentText;
      const delims = delimitersForFile(configManager.config, URI.parse(sourceUri).fsPath, projectRoot);
      const actions = scanTemplateActions(text, delims);
      const start = offsetOf(text, edit.range.start);
      const end = offsetOf(text, edit.range.end);
      if (!validateActionContentEdit(text, { start, end }, actions, delims)) return false;
    }
    return true;
  };

  return {
    name: 'gohtml-template',
    capabilities: {
      completionProvider: {
        triggerCharacters: ['.', '{', ' ', '|', '(', '"', "'", '$'],
      },
      hoverProvider: true,
      definitionProvider: true,
      signatureHelpProvider: {
        triggerCharacters: [' ', ',', '(', '"', "'"],
      },
      referencesProvider: true,
      renameProvider: { prepareProvider: true },
      documentSymbolProvider: true,
      foldingRangeProvider: true,
      documentLinkProvider: { resolveProvider: false },
      codeActionProvider: { codeActionKinds: ['quickfix'] },
      diagnosticProvider: {
        // Template semantic diagnostics depend on the project index, which can
        // become ready after the document version was last checked. Marking
        // inter-file dependencies avoids Volar's per-version diagnostic cache
        // so the post-index refresh recomputes template diagnostics.
        interFileDependencies: true,
        workspaceDiagnostics: false,
      },
      documentFormattingProvider: true,
    },
    create(context) {
      return {
        async provideCompletionItems(document, position, _completionContext, token) {
          if (document.languageId !== TEMPLATE_LANGUAGE_ID) return undefined;
          if (!documentAllowed(context, document.uri)) return undefined;
          if (token.isCancellationRequested) return undefined;
          const text = document.getText();
          const delims = delimitersFor(context, document.uri);
          const offset = document.offsetAt(position);
          if (!findActionAt(scanTemplateActions(text, delims), offset)) return undefined;
          try {
            await waitForHelperConfig();
            const uri = sourceUriOf(context, document.uri);
            const result = await helper.completeAction({ uri, text, position });
            if (!result.items.length) {
              return { isIncomplete: false, items: [] } satisfies CompletionList;
            }
            const replacement = result.replacement ?? { start: position, end: position };
            const items: CompletionItem[] = result.items.map((item) => ({
              label: item.label,
              kind: COMPLETION_KIND[item.kind] ?? (1 as CompletionItem['kind']),
              detail: item.detail,
              textEdit: {
                range: replacement,
                newText: item.label,
              },
            }));
            return { isIncomplete: false, items } satisfies CompletionList;
          } catch (error) {
            console.error(`[gohtml-template] completion failed: ${String(error)}`);
            return { isIncomplete: false, items: [] } satisfies CompletionList;
          }
        },
        async provideHover(document, position, token) {
          if (document.languageId !== TEMPLATE_LANGUAGE_ID) return undefined;
          if (!documentAllowed(context, document.uri)) return undefined;
          if (token.isCancellationRequested) return undefined;
          const text = document.getText();
          const delims = delimitersFor(context, document.uri);
          if (!findActionAt(scanTemplateActions(text, delims), document.offsetAt(position))) return undefined;
          try {
            await waitForHelperConfig();
            const uri = sourceUriOf(context, document.uri);
            const result = await helper.hover({ uri, text, position });
            if (!result.contents) {
              if (process.env.GOHTML_LSP_DEBUG) {
                console.error(
                  `[gohtml-template] hover empty status=${String(result.status)} reason=${String(result.reason ?? '')} position=${JSON.stringify(position)} uri=${uri}`,
                );
              }
              return undefined;
            }
            const hover: Hover = {
              contents: { kind: 'markdown', value: result.contents },
            };
            if (result.range) hover.range = result.range;
            return hover;
          } catch (error) {
            console.error(`[gohtml-template] hover failed: ${String(error)}`);
            return undefined;
          }
        },
        async provideDefinition(document, position, token) {
          if (document.languageId !== TEMPLATE_LANGUAGE_ID) return undefined;
          if (!documentAllowed(context, document.uri)) return undefined;
          if (token.isCancellationRequested) return undefined;
          const text = document.getText();
          const delims = delimitersFor(context, document.uri);
          if (!findActionAt(scanTemplateActions(text, delims), document.offsetAt(position))) return undefined;
          try {
            await waitForHelperConfig();
            const uri = sourceUriOf(context, document.uri);
            const result = await helper.definition({ uri, text, position });
            if (!result.locations.length) return undefined;
            const links: LocationLink[] = result.locations.map((loc) => ({
              targetUri: canonicalUri(loc.uri),
              targetRange: loc.range,
              targetSelectionRange: loc.range,
            }));
            return links;
          } catch (error) {
            console.error(`[gohtml-template] definition failed: ${String(error)}`);
            return undefined;
          }
        },
        async provideSignatureHelp(document, position, _signatureContext, token) {
          if (document.languageId !== TEMPLATE_LANGUAGE_ID) return undefined;
          if (!documentAllowed(context, document.uri)) return undefined;
          if (token.isCancellationRequested) return undefined;
          const text = document.getText();
          const delims = delimitersFor(context, document.uri);
          if (!findActionAt(scanTemplateActions(text, delims), document.offsetAt(position))) return undefined;
          try {
            await waitForHelperConfig();
            const uri = sourceUriOf(context, document.uri);
            const result = await helper.signatureHelp({ uri, text, position });
            if (result.status !== 'ok' || !result.signatures.length) return undefined;
            return {
              signatures: result.signatures.map((sig) => ({
                label: sig.label,
                documentation: sig.documentation,
                parameters: sig.parameters.map((p) => ({ label: p.label })),
              })),
              activeSignature: result.activeSignature,
              activeParameter: result.activeParameter,
            };
          } catch (error) {
            console.error(`[gohtml-template] signature help failed: ${String(error)}`);
            return undefined;
          }
        },
        async provideReferences(document, position, referenceContext, token) {
          if (document.languageId !== TEMPLATE_LANGUAGE_ID) return undefined;
          if (!documentAllowed(context, document.uri)) return undefined;
          if (token.isCancellationRequested) return undefined;
          const text = document.getText();
          const delims = delimitersFor(context, document.uri);
          if (!findActionAt(scanTemplateActions(text, delims), document.offsetAt(position))) return undefined;
          try {
            await waitForHelperConfig();
            const uri = sourceUriOf(context, document.uri);
            const result = await helper.references({
              uri,
              text,
              position,
              includeDeclaration: referenceContext.includeDeclaration,
            });
            return result.locations.map((loc) => ({ uri: canonicalUri(loc.uri), range: loc.range }));
          } catch (error) {
            console.error(`[gohtml-template] references failed: ${String(error)}`);
            return undefined;
          }
        },
        async provideRenameRange(document, position, token) {
          if (document.languageId !== TEMPLATE_LANGUAGE_ID) return undefined;
          if (!documentAllowed(context, document.uri)) return undefined;
          if (token.isCancellationRequested) return undefined;
          const text = document.getText();
          const delims = delimitersFor(context, document.uri);
          if (!findActionAt(scanTemplateActions(text, delims), document.offsetAt(position))) return undefined;
          try {
            await waitForHelperConfig();
            const uri = sourceUriOf(context, document.uri);
            const result = await helper.prepareRename({ uri, text, position });
            if (result.status !== 'ok' || !result.range) return undefined;
            return result.placeholder !== undefined
              ? { range: result.range, placeholder: result.placeholder }
              : result.range;
          } catch (error) {
            console.error(`[gohtml-template] prepareRename failed: ${String(error)}`);
            return undefined;
          }
        },
        async provideRenameEdits(document, position, newName, token) {
          if (document.languageId !== TEMPLATE_LANGUAGE_ID) return undefined;
          if (!documentAllowed(context, document.uri)) return undefined;
          if (token.isCancellationRequested) return undefined;
          const text = document.getText();
          const delims = delimitersFor(context, document.uri);
          if (!findActionAt(scanTemplateActions(text, delims), document.offsetAt(position))) return undefined;
          try {
            await waitForHelperConfig();
            const uri = sourceUriOf(context, document.uri);
            const result = await helper.rename({ uri, text, position, newName });
            if (result.status !== 'ok' || !result.edits.length) return undefined;
            if (!validateTemplateEdits(uri, result.edits, text)) {
              console.error('[gohtml-template] refusing unsafe rename edit crossing action delimiters or targeting Go files');
              return undefined;
            }
            return toWorkspaceEdit(result.edits);
          } catch (error) {
            console.error(`[gohtml-template] rename failed: ${String(error)}`);
            return undefined;
          }
        },
        async provideDocumentSymbols(document, token) {
          if (document.languageId !== TEMPLATE_LANGUAGE_ID) return undefined;
          if (!documentAllowed(context, document.uri)) return undefined;
          if (token.isCancellationRequested) return undefined;
          try {
            await waitForHelperConfig();
            const uri = sourceUriOf(context, document.uri);
            const result = await helper.documentSymbols({ uri, text: document.getText() });
            if (result.status !== 'ok') return undefined;
            return result.symbols.map((symbol) => ({
              name: symbol.name,
              detail: symbol.detail,
              kind: symbol.kind as DocumentSymbol['kind'],
              range: symbol.range,
              selectionRange: symbol.selectionRange,
              containerName: symbol.containerName,
              children: [],
            })) satisfies DocumentSymbol[];
          } catch (error) {
            console.error(`[gohtml-template] documentSymbols failed: ${String(error)}`);
            return undefined;
          }
        },
        async provideFoldingRanges(document, token) {
          if (document.languageId !== TEMPLATE_LANGUAGE_ID) return undefined;
          if (!documentAllowed(context, document.uri)) return undefined;
          if (token.isCancellationRequested) return undefined;
          try {
            await waitForHelperConfig();
            const uri = sourceUriOf(context, document.uri);
            const result = await helper.foldingRanges({ uri, text: document.getText() });
            if (result.status !== 'ok') return undefined;
            return result.ranges.map((range) => ({
              startLine: range.startLine,
              endLine: range.endLine,
              kind: range.kind,
            })) as FoldingRange[];
          } catch (error) {
            console.error(`[gohtml-template] foldingRanges failed: ${String(error)}`);
            return undefined;
          }
        },
        async provideDocumentLinks(document, token) {
          if (document.languageId !== TEMPLATE_LANGUAGE_ID) return undefined;
          if (!documentAllowed(context, document.uri)) return undefined;
          if (token.isCancellationRequested) return undefined;
          try {
            await waitForHelperConfig();
            const uri = sourceUriOf(context, document.uri);
            const result = await helper.documentLinks({ uri, text: document.getText() });
            if (result.status !== 'ok') return undefined;
            return result.links.map((link) => ({
              range: link.range,
              target: link.target ? canonicalUri(link.target) : undefined,
              tooltip: link.tooltip,
            })) satisfies DocumentLink[];
          } catch (error) {
            console.error(`[gohtml-template] documentLinks failed: ${String(error)}`);
            return undefined;
          }
        },
        async provideCodeActions(document, range, _codeActionContext, token) {
          if (document.languageId !== TEMPLATE_LANGUAGE_ID) return undefined;
          if (!documentAllowed(context, document.uri)) return undefined;
          if (token.isCancellationRequested) return undefined;
          try {
            await waitForHelperConfig();
            const uri = sourceUriOf(context, document.uri);
            const text = document.getText();
            const result = await helper.codeActions({ uri, text, start: range.start, end: range.end });
            if (result.status !== 'ok' || !result.actions.length) return undefined;
            const actions: CodeAction[] = [];
            for (const action of result.actions) {
              if (action.edits.some((edit) => edit.uri === uri) && !validateTemplateEdits(uri, action.edits, text)) {
                console.error('[gohtml-template] refusing unsafe code action edit');
                continue;
              }
              actions.push({
                title: action.title,
                kind: action.kind,
                edit: toWorkspaceEdit(action.edits),
              });
            }
            return actions;
          } catch (error) {
            console.error(`[gohtml-template] codeActions failed: ${String(error)}`);
            return undefined;
          }
        },
        async provideDiagnostics(document, token) {
          if (document.languageId !== TEMPLATE_LANGUAGE_ID) return undefined;
          if (!documentAllowed(context, document.uri)) return undefined;
          if (token.isCancellationRequested) return undefined;
          const text = document.getText();
          const delims = delimitersFor(context, document.uri);
          try {
            await waitForHelperConfig();
            const uri = sourceUriOf(context, document.uri);
            const result = await helper.diagnostics({ uri, text });
            const diagnostics: Diagnostic[] = result.diagnostics.map((d) => ({
              range: d.range,
              severity: d.severity as Diagnostic['severity'],
              code: d.code,
              source: 'gohtml-template',
              message: d.message,
            }));
            const configIssues = configManager.issues.filter((issue) => /delimiter/i.test(issue.message));
            for (const issue of configIssues) {
              const code = 'gohtml/config/delimiters';
              if (diagnostics.some((d) => d.code === code && d.message === issue.message)) continue;
              diagnostics.push({
                range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
                severity: issue.level === 'error' ? 1 : 2,
                code,
                source: 'gohtml-config',
                message: issue.message,
              });
            }
            const seen = new Set<string>();
            return diagnostics.filter((d) => {
              const key = `${d.range.start.line}:${d.range.start.character}-${d.range.end.line}:${d.range.end.character}:${String(d.code)}:${d.message}`;
              if (seen.has(key)) return false;
              seen.add(key);
              return true;
            });
          } catch (error) {
            console.error(`[gohtml-template] diagnostics failed, using local syntax only: ${String(error)}`);
            const configDiags: Diagnostic[] = configManager.issues
              .filter((issue) => /delimiter/i.test(issue.message))
              .map((issue) => ({
                range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
                severity: issue.level === 'error' ? 1 : 2,
                code: 'gohtml/config/delimiters',
                source: 'gohtml-config',
                message: issue.message,
              }));
            return [...localSyntaxDiagnostics(text, delims), ...configDiags];
          }
        },
        async provideDocumentFormattingEdits(document, _range, options, _embeddedContext, token) {
          if (document.languageId !== TEMPLATE_LANGUAGE_ID) return undefined;
          if (!documentAllowed(context, document.uri)) return undefined;
          if (token.isCancellationRequested) return undefined;
          const config = configManager.config;
          if (!config.format.enabled) return undefined;
          const original = document.getText();
          const delims = delimitersFor(context, document.uri);
          try {
            await waitForHelperConfig();
            const uri = sourceUriOf(context, document.uri);
            const result = await helper.format({
              uri,
              text: original,
              options: { tabWidth: config.format.tabWidth, useTabs: config.format.useTabs },
              delimiters: delims,
            });
            if (result.reason === 'parse-error') return undefined;
            if (!result.changed && !config.format.prettier) return undefined;
            let formatted = result.text;
            if (config.format.prettier) {
              formatted = await formatEmbeddedWithPrettier(formatted, config, projectRoot, undefined, delims);
            }
            if (formatted === original) return undefined;
            if (!actionsPreserved(original, formatted, delims)) {
              console.error('[gohtml-template] formatter output changed template action bytes; refusing edit');
              return undefined;
            }
            const fullRange: Range = {
              start: { line: 0, character: 0 },
              end: document.positionAt(original.length),
            };
            return [{ range: fullRange, newText: formatted }] satisfies TextEdit[];
          } catch (error) {
            console.error(`[gohtml-template] formatting failed: ${String(error)}`);
            return undefined;
          }
        },
      };
    },
  };
}

function offsetOf(text: string, position: { line: number; character: number }): number {
  let line = 0;
  let offset = 0;
  while (line < position.line && offset < text.length) {
    if (text[offset] === '\n') line++;
    offset++;
  }
  return Math.min(text.length, offset + position.character);
}
