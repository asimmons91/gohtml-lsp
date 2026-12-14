import { forEachEmbeddedCode, type LanguagePlugin } from '@volar/language-core';
import type { TypeScriptExtraServiceScript } from '@volar/typescript';
import type * as ts from 'typescript';
import type { URI } from 'vscode-uri';
import { GotmplVirtualCode } from '../template/virtualCode';

export const TEMPLATE_LANGUAGE_ID = 'gotmpl';
export const TEMPLATE_EXTENSIONS = ['.gotmpl', '.gohtml'] as const;

export function isTemplatePath(path: string): boolean {
  return TEMPLATE_EXTENSIONS.some((ext) => path.endsWith(ext));
}

/**
 * Volar language plugin for Go html/template files. The root virtual code owns
 * the host template; embedded codes carry masked HTML, CSS, and TS/JS docs.
 */
export const gotmplLanguagePlugin: LanguagePlugin<URI, GotmplVirtualCode> = {
  getLanguageId(uri) {
    if (isTemplatePath(uri.path)) return TEMPLATE_LANGUAGE_ID;
    return undefined;
  },
  createVirtualCode(uri, languageId, snapshot) {
    if (languageId === TEMPLATE_LANGUAGE_ID || isTemplatePath(uri.path)) {
      return new GotmplVirtualCode(snapshot);
    }
    return undefined;
  },
  updateVirtualCode(_uri, virtualCode, snapshot) {
    virtualCode.update(snapshot);
    return virtualCode;
  },
  typescript: {
    extraFileExtensions: [
      { extension: 'gotmpl', isMixedContent: true, scriptKind: 7 satisfies ts.ScriptKind.Deferred },
      { extension: 'gohtml', isMixedContent: true, scriptKind: 7 satisfies ts.ScriptKind.Deferred },
    ],
    getServiceScript() {
      return undefined;
    },
    getExtraServiceScripts(fileName, root) {
      const scripts: TypeScriptExtraServiceScript[] = [];
      for (const code of forEachEmbeddedCode(root)) {
        if (code.languageId === 'typescript') {
          scripts.push({
            fileName: `${fileName}.${code.id}.ts`,
            code,
            extension: '.ts',
            scriptKind: 3 satisfies ts.ScriptKind.TS,
          });
        } else if (code.languageId === 'javascript') {
          scripts.push({
            fileName: `${fileName}.${code.id}.js`,
            code,
            extension: '.js',
            scriptKind: 1 satisfies ts.ScriptKind.JS,
          });
        }
      }
      return scripts;
    },
  },
};
