import type { CompletionItem, CompletionList, Diagnostic, LanguageServicePlugin } from '@volar/language-service';
import { URI } from 'vscode-uri';
import type { HelperClient } from '../helper/client';
import { findActionAt, scanTemplateActions } from '../template/scanner';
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

/**
 * Volar language-service plugin that owns Go template actions: completions
 * inside {{ ... }} are delegated to the native Go helper, while embedded
 * HTML/CSS/TS services handle everything outside actions.
 */
export function createTemplateServicePlugin(helper: HelperClient): LanguageServicePlugin {
  return {
    name: 'gohtml-template',
    capabilities: {
      completionProvider: {
        triggerCharacters: ['.', '{', ' ', '|', '(', '"', "'"],
      },
      diagnosticProvider: {
        interFileDependencies: false,
        workspaceDiagnostics: false,
      },
    },
    create(context) {
      return {
        async provideCompletionItems(document, position, _completionContext, token) {
          if (document.languageId !== TEMPLATE_LANGUAGE_ID) return undefined;
          if (token.isCancellationRequested) return undefined;
          const text = document.getText();
          const offset = document.offsetAt(position);
          // Fast path: only actions are owned by the helper. Outside actions
          // return undefined so HTML/CSS/TypeScript services can answer.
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
        async provideDiagnostics(document, token) {
          if (document.languageId !== TEMPLATE_LANGUAGE_ID) return undefined;
          if (token.isCancellationRequested) return undefined;
          try {
            const uri = sourceUriOf(context, document.uri);
            const parsed = await helper.parseTemplate({ uri, text: document.getText() });
            const diagnostics: Diagnostic[] = parsed.diagnostics.map((d) => ({
              range: d.range,
              severity: d.severity as Diagnostic['severity'],
              code: d.code,
              source: 'gohtml-template',
              message: d.message,
            }));
            return diagnostics;
          } catch (error) {
            console.error(`[gohtml-template] diagnostics failed: ${String(error)}`);
            return [];
          }
        },
      };
    },
  };
}
