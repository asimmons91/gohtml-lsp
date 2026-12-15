import { forEachEmbeddedCode, type LanguagePlugin } from '@volar/language-core';
import type { TypeScriptExtraServiceScript } from '@volar/typescript';
import type * as ts from 'typescript';
import type { URI } from 'vscode-uri';
import { GotmplVirtualCode } from '../template/virtualCode';
import { configAllowsExtension, delimitersForFile, type ConfigManager } from '../config';

export const TEMPLATE_LANGUAGE_ID = 'gotmpl';
export const DEFAULT_TEMPLATE_EXTENSIONS = ['.gotmpl', '.gohtml', '.tmpl'] as const;
export const ALL_EXTRA_TEMPLATE_EXTENSIONS = ['gotmpl', 'gohtml', 'tmpl', 'html'] as const;

export function isDefaultTemplatePath(path: string): boolean {
  const lower = path.toLowerCase();
  return DEFAULT_TEMPLATE_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

export interface LanguagePluginOptions {
  config?: ConfigManager;
}

/**
 * Volar language plugin for Go html/template files. The root virtual code owns
 * the host template; embedded codes carry masked HTML, CSS, and TS/JS docs.
 * `.gotmpl`, `.gohtml`, and `.tmpl` are enabled by default; `.html` is enabled
 * only when the resolved project config explicitly includes it.
 */
export function createGotmplLanguagePlugin(options: LanguagePluginOptions = {}): LanguagePlugin<URI, GotmplVirtualCode> {
  const allows = (path: string): boolean => {
    const config = options.config?.config;
    if (config) return configAllowsExtension(config, path);
    return isDefaultTemplatePath(path);
  };

  return {
    getLanguageId(uri) {
      if (allows(uri.path)) return TEMPLATE_LANGUAGE_ID;
      return undefined;
    },
    createVirtualCode(uri, _languageId, snapshot) {
      if (allows(uri.path)) {
        const config = options.config?.config;
        const delimiters = config ? delimitersForFile(config, uri.fsPath, options.config!.rootPath) : undefined;
        return new GotmplVirtualCode(snapshot, delimiters);
      }
      return undefined;
    },
    updateVirtualCode(uri, virtualCode, snapshot) {
      const config = options.config?.config;
      const delimiters = config ? delimitersForFile(config, uri.fsPath, options.config!.rootPath) : undefined;
      virtualCode.update(snapshot, delimiters);
      return virtualCode;
    },
    typescript: {
      extraFileExtensions: ALL_EXTRA_TEMPLATE_EXTENSIONS.map((extension) => ({
        extension,
        isMixedContent: true,
        scriptKind: 7 satisfies ts.ScriptKind.Deferred,
      })),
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
}

export const gotmplLanguagePlugin = createGotmplLanguagePlugin();
