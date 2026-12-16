import * as cp from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
  LanguageClient,
  RevealOutputChannelOn,
  Trace,
  type LanguageClientOptions,
  type ServerOptions,
} from 'vscode-languageclient/node';
import { ensureExecutable } from './bootstrap';
import {
  buildServerArgs,
  buildServerEnv,
  findExecutableOnPath,
  normalizeSettings,
  parseJsonOutput,
  resolveExecutableSelection,
  selectPrimaryWorkspaceFolder,
  validateExecutableManifest,
  workspaceConfigurationResponse,
  type ExecutableManifest,
  type ExtensionSettings,
  type TraceServerSetting,
} from './config';
import { formatSetupReport, type SetupCheck } from './setup';

const CLIENT_ID = 'gohtmlLsp';
const CLIENT_NAME = 'Go HTML Template LSP';
const OUTPUT_CHANNEL_NAME = 'Go HTML Template LSP';
const BUILD_MANIFEST_RELATIVE = 'resources/build-manifest.json';

let outputChannel: vscode.LogOutputChannel | undefined;
let client: LanguageClient | undefined;
let extensionContext: vscode.ExtensionContext | undefined;
let operation: Promise<void> = Promise.resolve();
let warnedMultiRoot = false;
let configRestartTimer: NodeJS.Timeout | undefined;

function runExclusive<T>(task: () => Promise<T>): Promise<T> {
  const result = operation.then(task, task);
  operation = result.then(() => undefined, () => undefined);
  return result;
}

function extensionMetadata(context: vscode.ExtensionContext): {
  version: string;
  publisher: string;
  name: string;
  vscodeEngine: string;
  extensionPath: string;
  storageRoot: string;
} {
  const packageJSON = context.extension.packageJSON as {
    version?: string;
    publisher?: string;
    name?: string;
    engines?: { vscode?: string };
  };
  return {
    version: String(packageJSON.version ?? '0.0.0'),
    publisher: String(packageJSON.publisher ?? ''),
    name: String(packageJSON.name ?? ''),
    vscodeEngine: String(packageJSON.engines?.vscode ?? ''),
    extensionPath: context.extensionPath,
    storageRoot: context.globalStorageUri.fsPath,
  };
}

function readSettings(): ExtensionSettings {
  const config = vscode.workspace.getConfiguration(CLIENT_ID);
  return normalizeSettings({
    executable: config.get<string>('executable', ''),
    helperPath: config.get<string>('helperPath', ''),
    cacheDir: config.get<string>('cacheDir', ''),
    configPath: config.get<string>('configPath', ''),
    traceServer: config.get<TraceServerSetting>('trace.server', 'off'),
  });
}

function readBuildManifest(extensionPath: string): unknown {
  const file = path.join(extensionPath, ...BUILD_MANIFEST_RELATIVE.split('/'));
  if (!fs.existsSync(file)) return undefined;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
  } catch (error) {
    throw new Error(`invalid bundled build manifest ${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function log(level: 'info' | 'warn' | 'error' | 'debug', message: string): void {
  if (!outputChannel) return;
  if (level === 'info') outputChannel.info(message);
  else if (level === 'warn') outputChannel.warn(message);
  else if (level === 'error') outputChannel.error(message);
  else outputChannel.debug(message);
}

interface CommandResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}

function runCommand(
  command: string,
  args: string[],
  options: { cwd?: string; env: NodeJS.ProcessEnv; timeoutMs?: number },
): Promise<CommandResult> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (result: CommandResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const child = cp.spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', (error) => {
      finish({ status: null, stdout, stderr, error });
    });
    child.on('close', (code) => {
      finish({ status: code, stdout, stderr });
    });
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      finish({ status: null, stdout, stderr, error: new Error(`command timed out after ${options.timeoutMs ?? 15_000}ms`) });
    }, options.timeoutMs ?? 15_000);
    timer.unref?.();
  });
}

function requireWorkspaceContext(): {
  folder: vscode.WorkspaceFolder;
  primarySelection: ReturnType<typeof selectPrimaryWorkspaceFolder<vscode.WorkspaceFolder>>;
} | undefined {
  if (!vscode.workspace.isTrusted) {
    log('warn', 'Workspace is not trusted; gohtml-lsp will not start until the workspace is trusted.');
    return undefined;
  }
  const folders = vscode.workspace.workspaceFolders;
  const primarySelection = selectPrimaryWorkspaceFolder(folders);
  if (!primarySelection.folder) {
    log('warn', 'No workspace folder is open; open a Go template project folder to use gohtml-lsp.');
    return undefined;
  }
  if (primarySelection.unsupportedScheme) {
    throw new Error(
      `Unsupported workspace URI scheme '${primarySelection.unsupportedScheme}'. gohtml-lsp requires a local file workspace folder.`,
    );
  }
  if (primarySelection.multiRoot && !warnedMultiRoot) {
    warnedMultiRoot = true;
    const message = `gohtml-lsp supports a single workspace folder. Multi-root workspaces are unsupported; using ${primarySelection.folder.uri.fsPath} only.`;
    log('warn', message);
    void vscode.window.showWarningMessage(message);
  }
  return { folder: primarySelection.folder, primarySelection };
}

function prepareExecutable(
  settings: ExtensionSettings,
  context: vscode.ExtensionContext,
  workspaceRoot: string,
): { path: string; source: 'bundled' | 'override'; target: { label: string; executableName: string }; buildManifest?: unknown } {
  const metadata = extensionMetadata(context);
  const buildManifest = settings.executable ? undefined : readBuildManifest(metadata.extensionPath);
  const selection = resolveExecutableSelection({
    settings,
    extensionPath: metadata.extensionPath,
    workspaceRoot,
    version: metadata.version,
    publisher: metadata.publisher,
    extensionName: metadata.name,
    vscodeEngine: metadata.vscodeEngine,
    buildManifest,
  });
  if (selection.source === 'bundled') {
    if (!fs.existsSync(selection.path)) {
      throw new Error(
        `Bundled gohtml-lsp executable is missing for ${selection.target.label}: ${selection.path}. Reinstall the VSIX or set gohtmlLsp.executable.`,
      );
    }
    const expectedSize = (selection.buildManifest as { executableSize?: number } | undefined)?.executableSize;
    const actualSize = fs.statSync(selection.path).size;
    if (typeof expectedSize === 'number' && actualSize !== expectedSize) {
      throw new Error(
        `Bundled gohtml-lsp executable size mismatch for ${selection.target.label}: expected ${expectedSize} bytes, found ${actualSize}. Reinstall the VSIX.`,
      );
    }
    if (selection.buildManifest?.unsignedDarwin) {
      log('warn', `Development build: ${selection.target.label} executable was not signature-verified during packaging.`);
    }
    const executablePath = ensureExecutable({
      sourcePath: selection.path,
      storageRoot: context.globalStorageUri.fsPath,
      version: metadata.version,
      target: selection.target.label,
      expectedSha256: selection.buildManifest?.executableSha256,
      platform: process.platform,
      log: (message) => log('warn', message),
    });
    return { path: executablePath, source: 'bundled', target: selection.target, buildManifest: selection.buildManifest };
  }

  // Explicit override: never modify/copy the user's binary.
  if (!fs.existsSync(selection.path)) {
    throw new Error(`gohtmlLsp.executable does not exist: ${selection.path}`);
  }
  const stat = fs.statSync(selection.path);
  if (!stat.isFile()) {
    throw new Error(`gohtmlLsp.executable is not a file: ${selection.path}`);
  }
  if (process.platform !== 'win32') {
    try {
      fs.accessSync(selection.path, fs.constants.X_OK);
    } catch {
      throw new Error(`gohtmlLsp.executable is not executable: ${selection.path}`);
    }
  }
  return { path: selection.path, source: 'override', target: selection.target };
}

async function verifyExecutableManifest(
  executablePath: string,
  settings: ExtensionSettings,
  cwd: string,
  version: string,
  targetLabel: string,
): Promise<ExecutableManifest> {
  const result = await runCommand(executablePath, ['--print-manifest'], {
    cwd,
    env: buildServerEnv(process.env, settings),
    timeoutMs: 10_000,
  });
  if (result.error) {
    throw new Error(`failed to run ${executablePath} --print-manifest: ${result.error.message}${result.stderr ? ` (${result.stderr.trim()})` : ''}`);
  }
  if (result.status !== 0) {
    throw new Error(`${executablePath} --print-manifest exited with status ${String(result.status)}: ${result.stderr.trim() || result.stdout.trim()}`);
  }
  let manifest: unknown;
  try {
    manifest = parseJsonOutput(result.stdout);
  } catch (error) {
    throw new Error(`failed to parse --print-manifest output from ${executablePath}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const errors = validateExecutableManifest(manifest, version, targetLabel);
  if (errors.length > 0) {
    throw new Error(`selected gohtml-lsp executable failed validation: ${errors.join('; ')}`);
  }
  return manifest as ExecutableManifest;
}

function traceFromSetting(value: TraceServerSetting): Trace {
  if (value === 'messages') return Trace.Messages;
  if (value === 'verbose') return Trace.Verbose;
  return Trace.Off;
}

async function stopClientInternal(): Promise<void> {
  const active = client;
  client = undefined;
  if (!active) return;
  try {
    await active.stop(5000);
  } catch (error) {
    log('warn', `stopping language client failed: ${error instanceof Error ? error.message : String(error)}`);
    try {
      await active.dispose(1000);
    } catch {
      // ignore
    }
  }
}

async function startClientInternal(): Promise<boolean> {
  const context = extensionContext;
  if (!context) throw new Error('gohtml-lsp extension context is unavailable');
  const workspace = requireWorkspaceContext();
  if (!workspace) return false;
  const folder = workspace.folder;
  const workspaceRoot = folder.uri.fsPath;
  const settings = readSettings();
  const metadata = extensionMetadata(context);
  const prepared = prepareExecutable(settings, context, workspaceRoot);
  let manifest: ExecutableManifest;
  try {
    manifest = await verifyExecutableManifest(prepared.path, settings, workspaceRoot, metadata.version, prepared.target.label);
  } catch (error) {
    throw error;
  }
  log(
    'info',
    `Starting gohtml-lsp ${metadata.version} (${prepared.target.label}, ${prepared.source}) using ${prepared.path}` +
      (manifest.nodeVersion ? ` with embedded Node ${String(manifest.nodeVersion)}` : ''),
  );

  const serverOptions: ServerOptions = {
    command: prepared.path,
    args: buildServerArgs(settings),
    options: {
      cwd: workspaceRoot,
      env: buildServerEnv(process.env, settings),
    },
  };
  const clientOptions: LanguageClientOptions = {
    documentSelector: [{ language: 'gotmpl', scheme: 'file' }],
    workspaceFolder: folder,
    outputChannel,
    revealOutputChannelOn: RevealOutputChannelOn.Never,
    initializationOptions: undefined,
    middleware: {
      workspace: {
        configuration: async (params, _token, next) => {
          const items = Array.isArray((params as { items?: unknown[] }).items) ? (params as { items: unknown[] }).items : [];
          const needsDelegate = items.some((item) => {
            const section = item && typeof item === 'object' ? (item as { section?: unknown }).section : undefined;
            return typeof section === 'string' && section !== 'gohtmlLsp' && !section.startsWith('gohtmlLsp.');
          });
          let delegated: unknown[] | undefined;
          if (needsDelegate) {
            try {
              const result = await next(params, _token);
              if (Array.isArray(result)) delegated = result;
            } catch (error) {
              log('warn', `workspace/configuration delegation failed: ${error instanceof Error ? error.message : String(error)}`);
            }
          }
          return workspaceConfigurationResponse(items, delegated);
        },
      },
    },
  };
  const next = new LanguageClient(CLIENT_ID, CLIENT_NAME, serverOptions, clientOptions);
  client = next;
  try {
    await next.start();
    await next.setTrace(traceFromSetting(settings.traceServer));
  } catch (error) {
    if (client === next) client = undefined;
    try {
      await next.stop(1000);
    } catch {
      // ignore
    }
    throw new Error(`failed to start gohtml-lsp language server: ${error instanceof Error ? error.message : String(error)}`);
  }
  log('info', `gohtml-lsp language server started for ${workspaceRoot} (trace: ${settings.traceServer}).`);
  return true;
}

async function restartClientInternal(): Promise<boolean> {
  await stopClientInternal();
  return startClientInternal();
}

async function restartClientWithFeedback(): Promise<void> {
  const started = await runExclusive(async () => restartClientInternal());
  if (started) {
    void vscode.window.showInformationMessage('gohtml-lsp restarted.');
  } else {
    void vscode.window.showWarningMessage('gohtml-lsp did not start: open a trusted local folder containing your Go template project.');
  }
}

async function showManifestCommand(): Promise<void> {
  try {
    const workspace = requireWorkspaceContext();
    if (!workspace) {
      void vscode.window.showWarningMessage('gohtml-lsp: open a trusted local folder to inspect the server manifest.');
      return;
    }
    if (!extensionContext) throw new Error('extension context is unavailable');
    const root = workspace.folder.uri.fsPath;
    const settings = readSettings();
    const metadata = extensionMetadata(extensionContext);
    const prepared = prepareExecutable(settings, extensionContext, root);
    const result = await runCommand(prepared.path, ['--print-manifest'], {
      cwd: root,
      env: buildServerEnv(process.env, settings),
      timeoutMs: 10_000,
    });
    if (result.error || result.status !== 0) {
      throw new Error(result.error?.message ?? result.stderr.trim() ?? `exit status ${String(result.status)}`);
    }
    const manifest = parseJsonOutput(result.stdout);
    outputChannel?.info(`Manifest for ${prepared.path}:\n${JSON.stringify(manifest, null, 2)}`);
    outputChannel?.show(true);
    void vscode.window.showInformationMessage('gohtml-lsp manifest written to the Go HTML Template LSP output channel.');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log('error', `show manifest failed: ${message}`);
    outputChannel?.show(true);
    void vscode.window.showErrorMessage(`gohtml-lsp: ${message}`);
  }
}

function configStatusForFile(file: string): { status: 'valid' | 'missing' | 'invalid'; error?: string } {
  if (!fs.existsSync(file)) return { status: 'missing' };
  try {
    JSON.parse(fs.readFileSync(file, 'utf8'));
    return { status: 'valid' };
  } catch (error) {
    return { status: 'invalid', error: error instanceof Error ? error.message : String(error) };
  }
}

async function checkSetupCommand(): Promise<void> {
  try {
    const workspace = requireWorkspaceContext();
    if (!workspace) {
      void vscode.window.showWarningMessage('gohtml-lsp: open a trusted local folder to check setup.');
      return;
    }
    if (!extensionContext) throw new Error('extension context is unavailable');
    const root = workspace.folder.uri.fsPath;
    const settings = readSettings();
    const metadata = extensionMetadata(extensionContext);
    const env = buildServerEnv(process.env, settings);
    const reportInput: Parameters<typeof formatSetupReport>[0] = {
      extensionVersion: metadata.version,
      target: `${process.platform}-${process.arch}`,
      executablePath: '',
      executableSource: 'bundled',
      configPath: settings.configPath
        ? path.resolve(root, settings.configPath)
        : path.join(root, '.gohtml-lsp.json'),
      workspaceRoot: root,
      multiRoot: workspace.primarySelection.multiRoot,
      traceServer: settings.traceServer,
    };
    try {
      const prepared = prepareExecutable(settings, extensionContext, root);
      reportInput.executablePath = prepared.path;
      reportInput.executableSource = prepared.source;
      reportInput.target = prepared.target.label;
      try {
        reportInput.manifest = (await verifyExecutableManifest(prepared.path, settings, root, metadata.version, prepared.target.label)) as Record<string, unknown>;
      } catch (error) {
        reportInput.manifestError = error instanceof Error ? error.message : String(error);
      }
      const helperResult = await runCommand(prepared.path, ['--print-helper-path'], {
        cwd: root,
        env,
        timeoutMs: 30_000,
      });
      if (helperResult.error || helperResult.status !== 0) {
        reportInput.helperError = helperResult.error?.message ?? (helperResult.stderr.trim() || `exit status ${String(helperResult.status)}`);
      } else {
        reportInput.helperPath = helperResult.stdout.trim();
      }
    } catch (error) {
      reportInput.manifestError = error instanceof Error ? error.message : String(error);
    }
    const goResult = await runCommand('go', ['version'], { cwd: root, env, timeoutMs: 10_000 });
    if (goResult.error || goResult.status !== 0) {
      reportInput.goError = goResult.error?.message ?? (goResult.stderr.trim() || `exit status ${String(goResult.status)}`);
    } else {
      reportInput.goVersion = goResult.stdout.trim();
    }
    reportInput.goplsPath = findExecutableOnPath('gopls', env.PATH);
    const config = configStatusForFile(reportInput.configPath ?? path.join(root, '.gohtml-lsp.json'));
    reportInput.configStatus = config.status;
    reportInput.configError = config.error;
    const report = formatSetupReport(reportInput);
    outputChannel?.info(report);
    outputChannel?.show(true);
    const checks = report.split('\n').filter((line) => line.startsWith('['));
    const hasError = checks.some((line) => line.startsWith('[error]'));
    if (hasError) {
      void vscode.window.showWarningMessage('gohtml-lsp setup check found errors; see the Go HTML Template LSP output channel.');
    } else {
      void vscode.window.showInformationMessage('gohtml-lsp setup check completed; see the Go HTML Template LSP output channel.');
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log('error', `setup check failed: ${message}`);
    outputChannel?.show(true);
    void vscode.window.showErrorMessage(`gohtml-lsp: ${message}`);
  }
}

function scheduleRestartFromSettings(): void {
  if (configRestartTimer) clearTimeout(configRestartTimer);
  configRestartTimer = setTimeout(() => {
    configRestartTimer = undefined;
    log('info', 'gohtmlLsp settings changed; restarting language client.');
    void runExclusive(async () => {
      try {
        await restartClientInternal();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        log('error', `restart failed: ${message}`);
        void vscode.window.showErrorMessage(`gohtml-lsp restart failed: ${message}`);
      }
    });
  }, 150);
  configRestartTimer.unref?.();
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  extensionContext = context;
  outputChannel = vscode.window.createOutputChannel(OUTPUT_CHANNEL_NAME, { log: true });
  context.subscriptions.push(
    outputChannel,
    vscode.commands.registerCommand('gohtmlLsp.restart', async () => {
      try {
        await restartClientWithFeedback();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        log('error', `restart failed: ${message}`);
        outputChannel?.show(true);
        void vscode.window.showErrorMessage(`gohtml-lsp: ${message}`);
      }
    }),
    vscode.commands.registerCommand('gohtmlLsp.showManifest', showManifestCommand),
    vscode.commands.registerCommand('gohtmlLsp.checkSetup', checkSetupCommand),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration(CLIENT_ID)) scheduleRestartFromSettings();
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      warnedMultiRoot = false;
      scheduleRestartFromSettings();
    }),
    vscode.workspace.onDidGrantWorkspaceTrust(() => {
      void runExclusive(async () => {
        try {
          await startClientInternal();
        } catch (error) {
          log('error', error instanceof Error ? error.message : String(error));
        }
      });
    }),
  );

  if (!vscode.workspace.isTrusted) {
    log('info', 'Workspace is in restricted mode; gohtml-lsp is inactive until the workspace is trusted.');
    return;
  }
  const hasFolder = Boolean(vscode.workspace.workspaceFolders?.length);
  if (!hasFolder) {
    log('warn', 'No workspace folder is open; open a Go template project folder to start gohtml-lsp.');
    return;
  }
  try {
    await runExclusive(async () => {
      await startClientInternal();
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log('error', message);
    outputChannel?.show(true);
    void vscode.window.showErrorMessage(`gohtml-lsp: ${message}`);
  }
}

export async function deactivate(): Promise<void> {
  if (configRestartTimer) {
    clearTimeout(configRestartTimer);
    configRestartTimer = undefined;
  }
  await runExclusive(async () => {
    await stopClientInternal();
  });
  extensionContext = undefined;
  outputChannel = undefined;
}

// Exported for focused unit tests of pure behavior without the VS Code runtime.
export const _internals = {
  readSettings,
  prepareExecutable,
  verifyExecutableManifest,
  traceFromSetting,
};
