import type {
  CompletionItem,
  CompletionList,
  Diagnostic,
  Hover,
  LanguageServicePlugin,
  LocationLink,
  Range,
  TextEdit,
} from '@volar/language-service';
import { URI } from 'vscode-uri';
import type { HelperClient } from '../helper/client';
import { configAllowsExtension, type ConfigManager } from '../config';
import { findActionAt, scanTemplateActions } from '../template/scanner';
import { actionsPreserved } from '../template/sourceMap';
import { formatEmbeddedWithPrettier } from '../format/prettier';
import { TEMPLATE_LANGUAGE_ID } from './languagePlugin';

const COMPLETION_KIND: Record<string, CompletionItem['kind']> = {
  field: 5 as CompletionItem['kind'],
  method: 2 as CompletionItem['kind'],
  function: 3 as CompletionItem['kind'],
  variable: 6 as CompletionItem['kind'],
  keyword: 14 as CompletionItem['kind'],
};

function sourceUriOf(context: Parameters<LanguageServicePlugin['create']>[0], documentUri: string): string {
  const decoded = context.decodeEmbeddedDocumentUri(URI.parse(documentUri));
  return (decoded ? decoded[0] : URI.parse(documentUri)).toString();
}

function localSyntaxDiagnostics(text: string): Diagnostic[] {
  const actions = scanTemplateActions(text);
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
        range: { start: posAt(action.start), end: posAt(action.end) },
        severity: 1,
        code: 'template/parse',
        source: 'gohtml-template',
        message: 'Empty template action',
      });
    }
  }
  return diags;
}

/**
 * Volar language-service plugin that owns Go template actions: completions,
 * hover, definitions, diagnostics, and whole-document formatting are delegated
 * to the native Go helper. Embedded HTML/CSS/TS services handle everything
 * outside actions.
 */
export function createTemplateServicePlugin(helper: HelperClient, configManager: ConfigManager): LanguageServicePlugin {
  const projectRoot = configManager.rootPath;
  const documentAllowed = (context: Parameters<LanguageServicePlugin['create']>[0], documentUri: string): boolean => {
    const sourceUri = sourceUriOf(context, documentUri);
    try {
      const filePath = URI.parse(sourceUri).fsPath;
      return configAllowsExtension(configManager.config, filePath);
    } catch {
      return true;
    }
  };
  return {
    name: 'gohtml-template',
    capabilities: {
      completionProvider: {
        triggerCharacters: ['.', '{', ' ', '|', '(', '"', "'"],
      },
      hoverProvider: true,
      definitionProvider: true,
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
          const offset = document.offsetAt(position);
          // Only actions are owned by the helper; outside actions return
          // undefined so HTML/CSS/TypeScript services can answer.
          if (!findActionAt(scanTemplateActions(text), offset)) return undefined;
          try {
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
          const offset = document.offsetAt(position);
          if (!findActionAt(scanTemplateActions(text), offset)) return undefined;
          try {
            const uri = sourceUriOf(context, document.uri);
            const result = await helper.hover({ uri, text, position });
            if (!result.contents) return undefined;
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
          const offset = document.offsetAt(position);
          if (!findActionAt(scanTemplateActions(text), offset)) return undefined;
          try {
            const uri = sourceUriOf(context, document.uri);
            const result = await helper.definition({ uri, text, position });
            if (!result.locations.length) return undefined;
            const links: LocationLink[] = result.locations.map((loc) => ({
              targetUri: loc.uri,
              targetRange: loc.range,
              targetSelectionRange: loc.range,
            }));
            return links;
          } catch (error) {
            console.error(`[gohtml-template] definition failed: ${String(error)}`);
            return undefined;
          }
        },
        async provideDiagnostics(document, token) {
          if (document.languageId !== TEMPLATE_LANGUAGE_ID) return undefined;
          if (!documentAllowed(context, document.uri)) return undefined;
          if (token.isCancellationRequested) return undefined;
          const text = document.getText();
          try {
            const uri = sourceUriOf(context, document.uri);
            const result = await helper.diagnostics({ uri, text });
            return result.diagnostics.map((d) => ({
              range: d.range,
              severity: d.severity as Diagnostic['severity'],
              code: d.code,
              source: 'gohtml-template',
              message: d.message,
            })) satisfies Diagnostic[];
          } catch (error) {
            console.error(`[gohtml-template] diagnostics failed, using local syntax only: ${String(error)}`);
            return localSyntaxDiagnostics(text);
          }
        },
        async provideDocumentFormattingEdits(document, range, options, _embeddedContext, token) {
          if (document.languageId !== TEMPLATE_LANGUAGE_ID) return undefined;
          if (!documentAllowed(context, document.uri)) return undefined;
          if (token.isCancellationRequested) return undefined;
          const config = configManager.config;
          if (!config.format.enabled) return undefined;
          const original = document.getText();
          try {
            const uri = sourceUriOf(context, document.uri);
            const result = await helper.format({
              uri,
              text: original,
              options: { tabWidth: config.format.tabWidth, useTabs: config.format.useTabs },
            });
            if (result.reason === 'parse-error') return undefined;
            if (!result.changed && !config.format.prettier) return undefined;
            let formatted = result.text;
            if (config.format.prettier) {
              formatted = await formatEmbeddedWithPrettier(formatted, config, projectRoot);
            }
            if (formatted === original) return undefined;
            if (!actionsPreserved(original, formatted)) {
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
