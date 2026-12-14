import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  createConnection,
  createServer,
  createTypeScriptProject,
  loadTsdkByPath,
  type InitializeParams,
  type InitializeResult,
} from '@volar/language-server/node.js';
import { create as createCssService } from 'volar-service-css';
import { create as createHtmlService } from 'volar-service-html';
import { create as createTypeScriptServices } from 'volar-service-typescript';
import { ErrorCodes, ResponseError } from 'vscode-languageserver';
import { HelperClient } from '../helper/client';
import { ConfigManager, parseCliArgs, toProjectSettings, type GohtmlConfig } from '../config';
import { resolveHelperBin, resolveTypescriptLibDir } from '../paths';
import { createGotmplLanguagePlugin } from './languagePlugin';
import { createTemplateServicePlugin } from './templateService';
import { computeSyntheticTsconfig } from './tsconfig';

export interface RunServerOptions {
  argv?: string[];
  configPath?: string;
}

function rootPathFromParams(params: InitializeParams): string {
  const uri = params.rootUri ?? params.workspaceFolders?.[0]?.uri;
  if (typeof uri === 'string' && uri.startsWith('file:')) {
    try {
      return fileURLToPath(uri);
    } catch {
      // fall through
    }
  }
  return process.cwd();
}

function logIssues(issues: Array<{ level: string; message: string }>): void {
  for (const issue of issues) {
    console.error(`[gohtml-lsp] config ${issue.level}: ${issue.message}`);
  }
}

const LSP_REQUEST_HANDLER_METHODS = [
  'onCompletion',
  'onCompletionResolve',
  'onHover',
  'onSignatureHelp',
  'onDeclaration',
  'onDefinition',
  'onTypeDefinition',
  'onImplementation',
  'onReferences',
  'onDocumentHighlight',
  'onDocumentSymbol',
  'onCodeAction',
  'onCodeActionResolve',
  'onCodeLens',
  'onCodeLensResolve',
  'onDocumentFormatting',
  'onDocumentRangeFormatting',
  'onDocumentOnTypeFormatting',
  'onRenameRequest',
  'onPrepareRename',
  'onDocumentLinks',
  'onDocumentLinkResolve',
  'onDocumentColor',
  'onColorPresentation',
  'onFoldingRanges',
  'onSelectionRanges',
  'onWorkspaceSymbol',
  'onWorkspaceSymbolResolve',
  'onExecuteCommand',
] as const;

const LSP_POSITION_METHODS = new Set([
  'onCompletion',
  'onHover',
  'onSignatureHelp',
  'onDeclaration',
  'onDefinition',
  'onTypeDefinition',
  'onImplementation',
  'onReferences',
  'onDocumentHighlight',
  'onRenameRequest',
  'onPrepareRename',
  'onDocumentOnTypeFormatting',
]);

const LSP_RANGE_METHODS = new Set(['onDocumentRangeFormatting', 'onCodeAction', 'onColorPresentation']);
const LSP_OBJECT_RESOLVE_METHODS = new Set([
  'onCompletionResolve',
  'onCodeActionResolve',
  'onCodeLensResolve',
  'onDocumentLinkResolve',
  'onWorkspaceSymbolResolve',
]);

function isLspObject(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isLspPosition(value: unknown): boolean {
  return (
    isLspObject(value) &&
    typeof value.line === 'number' &&
    Number.isInteger(value.line) &&
    value.line >= 0 &&
    typeof value.character === 'number' &&
    Number.isInteger(value.character) &&
    value.character >= 0
  );
}

function isLspRange(value: unknown): boolean {
  return isLspObject(value) && isLspPosition(value.start) && isLspPosition(value.end);
}

function isValidLspRequestParams(method: string, params: unknown): boolean {
  if (method === 'onExecuteCommand') {
    return isLspObject(params) && typeof params.command === 'string' && Array.isArray(params.arguments ?? []);
  }
  if (method === 'onWorkspaceSymbol') {
    return isLspObject(params) && typeof params.query === 'string';
  }
  if (LSP_OBJECT_RESOLVE_METHODS.has(method)) {
    return isLspObject(params);
  }
  if (!isLspObject(params) || typeof params.textDocument?.uri !== 'string') {
    return false;
  }
  if (LSP_POSITION_METHODS.has(method) && !isLspPosition(params.position)) {
    return false;
  }
  if (method === 'onSelectionRanges') {
    return Array.isArray(params.positions) && params.positions.every(isLspPosition);
  }
  if (LSP_RANGE_METHODS.has(method) && !isLspRange(params.range)) {
    return false;
  }
  if (method === 'onDocumentFormatting' || method === 'onDocumentRangeFormatting' || method === 'onDocumentOnTypeFormatting') {
    if (!isLspObject(params.options)) return false;
  }
  if (method === 'onDocumentOnTypeFormatting' && typeof params.ch !== 'string') return false;
  if (method === 'onRenameRequest' && typeof params.newName !== 'string') return false;
  if (method === 'onCodeAction' && !isLspObject(params.context)) return false;
  if (method === 'onColorPresentation' && !isLspObject(params.color)) return false;
  return true;
}

/**
 * Starts the LSP server over stdio. Exported for the CLI and tests; the CLI
 * invokes it once with the process argv.
 */
export async function runServer(options: RunServerOptions = {}): Promise<void> {
  const argv = options.argv ?? process.argv.slice(2);
  const parsedCli = parseCliArgs(argv);
  const configPath = options.configPath ?? parsedCli.configPath;
  const connection = createConnection();
  for (const method of LSP_REQUEST_HANDLER_METHODS) {
    const original = (connection as any)[method]?.bind(connection);
    if (typeof original !== 'function') continue;
    (connection as any)[method] = (handler: any) =>
      original((params: any, ...rest: any[]) => {
        if (!isValidLspRequestParams(method, params)) {
          throw new ResponseError(ErrorCodes.InvalidParams, `${method.slice(2)} received invalid params`);
        }
        return handler(params, ...rest);
      });
  }
  const server = createServer(connection);
  connection.listen();

  let configManager: ConfigManager | undefined;
  let helper: HelperClient | undefined;
  let rootPath = process.cwd();
  let rootUri = pathToFileURL(rootPath).href;
  let refreshTimer: NodeJS.Timeout | undefined;
  let configWatcher: fs.FSWatcher | undefined;
  let templateWatchers: fs.FSWatcher[] = [];
  let watchedTemplateRootsKey = '';
  let syntheticTsconfig: string | undefined;
  let syntheticTsconfigVersion = 0;
  let syntheticTsconfigPath = '';

  const resolvedConfigPath = (): string =>
    configPath ? path.resolve(rootPath, configPath) : path.join(rootPath, '.gohtml-lsp.json');

  const refresh = (): void => {
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined;
      try {
        void server.languageFeatures.requestRefresh(false).catch((error) => {
          console.error(`[gohtml-lsp] refresh failed: ${String(error)}`);
        });
      } catch (error) {
        console.error(`[gohtml-lsp] refresh failed: ${String(error)}`);
      }
    }, 120);
  };

  const configureHelper = async (): Promise<void> => {
    if (!helper || !configManager) return;
    try {
      await helper.configure({ rootUri, settings: toProjectSettings(configManager.config) });
    } catch (error) {
      console.error(`[gohtml-lsp] failed to configure helper: ${String(error)}`);
    }
  };

  const applyConfigToHelper = (): void => {
    if (!helper || !configManager) return;
    const config = configManager.config;
    helper.updateOptions({
      binPath: resolveHelperBin(config.helper.path, rootPath),
      cwd: rootPath,
      requestTimeoutMs: config.helper.timeoutMs,
    });
  };

  const updateSyntheticTsconfig = (): boolean => {
    if (!configManager) return false;
    let next: string | undefined;
    try {
      next = computeSyntheticTsconfig(rootPath, configManager.config);
    } catch (error) {
      console.error(`[gohtml-lsp] failed to apply tsconfig config override: ${String(error)}; using project/inferred TypeScript options`);
      next = undefined;
    }
    if (next === syntheticTsconfig) return false;
    syntheticTsconfig = next;
    syntheticTsconfigVersion++;
    try {
      const project = server.project as { reload?: () => void } | undefined;
      project?.reload?.();
    } catch (error) {
      console.error(`[gohtml-lsp] failed to reload TypeScript project: ${String(error)}`);
    }
    return true;
  };

  const stopTemplateWatchers = (): void => {
    for (const watcher of templateWatchers) {
      try {
        watcher.close();
      } catch {
        // ignore
      }
    }
    templateWatchers = [];
    watchedTemplateRootsKey = '';
  };

  const startTemplateWatchers = (): void => {
    if (!configManager) return;
    const roots = configManager.config.templateRoots.length > 0 ? configManager.config.templateRoots : ['.'];
    const key = JSON.stringify([rootPath, roots]);
    if (key === watchedTemplateRootsKey) return;
    stopTemplateWatchers();
    watchedTemplateRootsKey = key;
    // Watch template roots when the platform supports recursive fs.watch.
    const ignored = /(^|[\\/])(node_modules|\.git|\.corpus|vendor)([\\/]|$)/;
    for (const root of roots) {
      const absolute = path.resolve(rootPath, root);
      if (!fs.existsSync(absolute)) continue;
      try {
        let timer: NodeJS.Timeout | undefined;
        let needsReindex = false;
        const watcher = fs.watch(absolute, { recursive: true }, (_event, filename) => {
          const name = filename ? String(filename) : '';
          if (ignored.test(name)) return;
          const lower = name.toLowerCase();
          const isGo = lower.endsWith('.go');
          const isTemplate = lower.endsWith('.gotmpl') || lower.endsWith('.gohtml') || lower.endsWith('.tmpl') || lower.endsWith('.html');
          if (!isGo && !isTemplate) return;
          if (isGo) needsReindex = true;
          if (timer) clearTimeout(timer);
          timer = setTimeout(() => {
            const reindex = needsReindex;
            needsReindex = false;
            if (reindex) void configureHelper();
            refresh();
          }, 400);
          timer.unref?.();
        });
        templateWatchers.push(watcher);
      } catch (error) {
        console.error(`[gohtml-lsp] recursive template watcher unavailable for ${absolute}: ${String(error)}`);
      }
    }
  };

  const reloadConfig = (): void => {
    if (!configManager) return;
    const resolved = configManager.reload();
    logIssues(resolved.issues);
    applyConfigToHelper();
    updateSyntheticTsconfig();
    startTemplateWatchers();
    void configureHelper();
    refresh();
  };

  const startWatchers = (): void => {
    if (!configManager) return;
    const configFile = resolvedConfigPath();
    try {
      fs.watchFile(configFile, { interval: 400 }, (curr, prev) => {
        if (curr.mtimeMs !== prev.mtimeMs || curr.size !== prev.size) reloadConfig();
      });
    } catch (error) {
      console.error(`[gohtml-lsp] could not watch config file: ${String(error)}`);
    }
    startTemplateWatchers();
    try {
      const configDir = path.dirname(configFile);
      const configName = path.basename(configFile);
      configWatcher = fs.watch(configDir, (_event, filename) => {
        if (!filename || String(filename) === configName) reloadConfig();
      });
    } catch {
      // Polling watcher above remains active.
    }
  };

  connection.onInitialize((params: InitializeParams): InitializeResult => {
    rootPath = rootPathFromParams(params);
    rootUri = pathToFileURL(rootPath).href;
    const initOptions = (params.initializationOptions as any)?.gohtml ?? params.initializationOptions;
    configManager = new ConfigManager({ rootPath, initOptions, configPath });
    logIssues(configManager.issues);
    const config: GohtmlConfig = configManager.config;
    helper = new HelperClient({
      binPath: resolveHelperBin(config.helper.path, rootPath),
      cwd: rootPath,
      requestTimeoutMs: config.helper.timeoutMs,
      log: (message) => console.error(`[gohtml-lsp] ${message}`),
    });
    helper.setNotificationHandler((method, notificationParams) => {
      if (method === 'project/indexed') {
        const p = notificationParams as { state?: string; indexedPackages?: number; candidatePackages?: number; error?: string } | undefined;
        console.error(
          `[gohtml-lsp] project index ${p?.state ?? 'update'} (${p?.indexedPackages ?? 0}/${p?.candidatePackages ?? 0} packages)${p?.error ? `: ${p.error}` : ''}`,
        );
        refresh();
      }
    });

    // Synthesize tsconfig defaults when the project has none, or when config
    // overrides tsconfig. The server serves this virtual file at <root>/tsconfig.json
    // and updates it when config reloads or workspace settings arrive.
    syntheticTsconfigPath = path.resolve(rootPath, 'tsconfig.json');
    try {
      syntheticTsconfig = computeSyntheticTsconfig(rootPath, config);
    } catch (error) {
      console.error(`[gohtml-lsp] failed to apply tsconfig config override: ${String(error)}; using project/inferred TypeScript options`);
      syntheticTsconfig = undefined;
    }
    syntheticTsconfigVersion++;
    {
      const fsApi = server.fileSystem as any;
      const originalStat = fsApi.stat.bind(fsApi);
      const originalReadFile = fsApi.readFile.bind(fsApi);
      const isSynthetic = (uri: any): boolean => {
        try {
          return path.resolve(uri.fsPath) === syntheticTsconfigPath;
        } catch {
          return false;
        }
      };
      fsApi.stat = (uri: any) => {
        if (syntheticTsconfig !== undefined && isSynthetic(uri)) {
          return {
            type: 1,
            ctime: 0,
            mtime: syntheticTsconfigVersion,
            size: Buffer.byteLength(syntheticTsconfig, 'utf8'),
          };
        }
        return originalStat(uri);
      };
      fsApi.readFile = (uri: any, encoding?: string) => {
        if (syntheticTsconfig !== undefined && isSynthetic(uri)) return syntheticTsconfig;
        return originalReadFile(uri, encoding);
      };
    }

    const tsdk = loadTsdkByPath(resolveTypescriptLibDir(), params.locale);
    const result = server.initialize(
      params,
      createTypeScriptProject(tsdk.typescript, tsdk.diagnosticMessages, () => ({
        languagePlugins: [createGotmplLanguagePlugin({ config: configManager })],
      })),
      [
        createHtmlService(),
        createCssService(),
        ...createTypeScriptServices(tsdk.typescript),
        createTemplateServicePlugin(helper, configManager),
      ],
    );
    result.capabilities.positionEncoding = 'utf-16';
    return result;
  });

  connection.onInitialized(() => {
    server.initialized();
    void configureHelper();
    startWatchers();
    const supportsWorkspaceConfig = Boolean((server.initializeParams as any)?.capabilities?.workspace?.configuration);
    if (supportsWorkspaceConfig) {
      void connection.workspace
        .getConfiguration({ section: 'gohtmlLsp', scopeUri: rootUri })
        .then((settings) => {
          if (!configManager || settings === null || settings === undefined) return;
          const resolved = configManager.setWorkspaceSettings(settings);
          logIssues(resolved.issues);
          applyConfigToHelper();
          updateSyntheticTsconfig();
          return configureHelper().then(() => refresh());
        })
        .catch((error) => {
          console.error(`[gohtml-lsp] workspace/configuration failed: ${String(error)}`);
        });
    }
  });

  connection.onShutdown(async () => {
    if (refreshTimer) clearTimeout(refreshTimer);
    try {
      fs.unwatchFile(resolvedConfigPath());
    } catch {
      // ignore
    }
    configWatcher?.close();
    stopTemplateWatchers();
    server.shutdown();
    await helper?.dispose().catch(() => {});
  });

  connection.onExit(() => {
    helper?.kill();
  });
}
