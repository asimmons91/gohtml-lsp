import {
  createConnection,
  createServer,
  createTypeScriptProject,
  loadTsdkByPath,
  type InitializeParams,
  type InitializeResult,
} from '@volar/language-server/node';
import { create as createCssService } from 'volar-service-css';
import { create as createHtmlService } from 'volar-service-html';
import { create as createTypeScriptServices } from 'volar-service-typescript';
import { HelperClient } from '../helper/client';
import { DEFAULT_HELPER_BIN, SPIKE_ROOT, TYPESCRIPT_LIB_DIR } from '../paths';
import { gotmplLanguagePlugin } from './languagePlugin';
import { createTemplateServicePlugin } from './templateService';

function helperTimeoutMs(): number | undefined {
  const raw = process.env.GOHTML_HELPER_TIMEOUT_MS;
  if (!raw) return undefined;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

const helper = new HelperClient({
  binPath: DEFAULT_HELPER_BIN,
  cwd: SPIKE_ROOT,
  requestTimeoutMs: helperTimeoutMs(),
});

const connection = createConnection();
const server = createServer(connection);

connection.listen();

connection.onInitialize((params: InitializeParams): InitializeResult => {
  const initOptions = params.initializationOptions as { typescript?: { tsdk?: string } } | undefined;
  const tsdkPath = initOptions?.typescript?.tsdk ?? TYPESCRIPT_LIB_DIR;
  const tsdk = loadTsdkByPath(tsdkPath, params.locale);

  const result = server.initialize(
    params,
    createTypeScriptProject(tsdk.typescript, tsdk.diagnosticMessages, () => ({
      languagePlugins: [gotmplLanguagePlugin],
    })),
    [
      createHtmlService(),
      createCssService(),
      ...createTypeScriptServices(tsdk.typescript),
      createTemplateServicePlugin(helper),
    ],
  );
  // Pin the protocol to UTF-16 (the LSP default) for every client.
  result.capabilities.positionEncoding = 'utf-16';
  return result;
});

connection.onInitialized(server.initialized);

connection.onShutdown(async () => {
  server.shutdown();
  await helper.dispose();
});

process.on('exit', () => helper.kill());
