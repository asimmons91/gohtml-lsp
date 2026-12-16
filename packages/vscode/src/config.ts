import fs from 'node:fs';
import path from 'node:path';
import {
  bundledExecutableRelativePath,
  supportedTargetLabels,
  targetForHost,
  type ExtensionTarget,
} from './targets';

export type TraceServerSetting = 'off' | 'messages' | 'verbose';

export interface ExtensionSettings {
  executable: string;
  helperPath: string;
  cacheDir: string;
  configPath: string;
  traceServer: TraceServerSetting;
}

export interface RawExtensionSettings {
  executable?: unknown;
  helperPath?: unknown;
  cacheDir?: unknown;
  configPath?: unknown;
  traceServer?: unknown;
}

export interface ExecutableManifest {
  version?: unknown;
  target?: unknown;
  nodeVersion?: unknown;
  nodeBinarySha256?: unknown;
  helperSha256?: unknown;
  helperName?: unknown;
  typescriptVersion?: unknown;
  packaged?: unknown;
}

export interface BuildManifest {
  version: string;
  target: string;
  executable: string;
  executableSha256: string;
  executableSize: number;
  extensionVersion: string;
  extensionPublisher: string;
  extensionName: string;
  vscodeEngine: string;
  unsignedDarwin: boolean;
}

export interface ExecutableSelection {
  path: string;
  source: 'bundled' | 'override';
  target: ExtensionTarget;
  buildManifest?: BuildManifest;
}

export interface BuildManifestValidationInput {
  version: string;
  extensionPublisher: string;
  extensionName: string;
  vscodeEngine: string;
  target: ExtensionTarget;
}

function stringSetting(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function traceSetting(value: unknown): TraceServerSetting {
  return value === 'messages' || value === 'verbose' ? value : 'off';
}

export function normalizeSettings(raw: RawExtensionSettings | undefined): ExtensionSettings {
  return {
    executable: stringSetting(raw?.executable),
    helperPath: stringSetting(raw?.helperPath),
    cacheDir: stringSetting(raw?.cacheDir),
    configPath: stringSetting(raw?.configPath),
    traceServer: traceSetting(raw?.traceServer),
  };
}

export function resolveBundledExecutablePath(extensionPath: string, target: ExtensionTarget): string {
  return path.join(extensionPath, ...bundledExecutableRelativePath(target).split('/'));
}

export function resolveExecutableSelection(options: {
  settings: ExtensionSettings;
  extensionPath: string;
  workspaceRoot: string;
  version: string;
  publisher: string;
  extensionName: string;
  vscodeEngine: string;
  platform?: string;
  arch?: string;
  buildManifest?: unknown;
}): ExecutableSelection {
  const target = targetForHost(options.platform, options.arch);
  if (!target) {
    throw new Error(
      `Unsupported platform ${options.platform ?? process.platform}-${options.arch ?? process.arch}; supported gohtml-lsp targets: ${supportedTargetLabels().join(', ')}`,
    );
  }
  if (options.settings.executable) {
    const resolved = path.isAbsolute(options.settings.executable)
      ? options.settings.executable
      : path.resolve(options.workspaceRoot, options.settings.executable);
    return { path: resolved, source: 'override', target };
  }
  if (!options.buildManifest) {
    throw new Error(
      'Bundled gohtml-lsp executable metadata is missing. Reinstall the VSIX or set gohtmlLsp.executable to a standalone gohtml-lsp executable.',
    );
  }
  const errors = validateBuildManifest(options.buildManifest, {
    version: options.version,
    extensionPublisher: options.publisher,
    extensionName: options.extensionName,
    vscodeEngine: options.vscodeEngine,
    target,
  });
  if (errors.length > 0) {
    throw new Error(`Bundled gohtml-lsp metadata is invalid: ${errors.join('; ')}`);
  }
  return {
    path: resolveBundledExecutablePath(options.extensionPath, target),
    source: 'bundled',
    target,
    buildManifest: options.buildManifest as BuildManifest,
  };
}

export function buildServerArgs(settings: ExtensionSettings): string[] {
  const args = ['--stdio'];
  if (settings.configPath) args.push('--config', settings.configPath);
  return args;
}

export function buildServerEnv(
  baseEnv: NodeJS.ProcessEnv,
  settings: ExtensionSettings,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  if (settings.helperPath) env.GOHTML_HELPER_BIN = settings.helperPath;
  if (settings.cacheDir) env.GOHTML_CACHE_DIR = settings.cacheDir;
  return env;
}

export function parseJsonOutput(stdout: string): unknown {
  const trimmed = stdout.trim();
  if (!trimmed) throw new Error('empty output; expected JSON');
  try {
    return JSON.parse(trimmed);
  } catch (error) {
    throw new Error(`invalid JSON output: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function validateExecutableManifest(
  manifest: unknown,
  expectedVersion: string,
  expectedTarget: string,
): string[] {
  const errors: string[] = [];
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return ['manifest is not a JSON object'];
  }
  const value = manifest as ExecutableManifest;
  if (value.packaged === false) errors.push('executable reports source-mode manifest instead of a packaged standalone executable');
  if (typeof value.version !== 'string') errors.push('manifest version is missing');
  else if (value.version !== expectedVersion) errors.push(`manifest version ${value.version} does not match extension version ${expectedVersion}`);
  if (typeof value.target !== 'string') errors.push('manifest target is missing');
  else if (value.target !== expectedTarget) errors.push(`manifest target ${value.target} does not match host target ${expectedTarget}`);
  if (typeof value.nodeVersion !== 'string' || !value.nodeVersion) errors.push('manifest embedded Node version is missing');
  if (typeof value.helperSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.helperSha256)) {
    errors.push('manifest helper SHA-256 is missing or invalid');
  }
  if (typeof value.helperName !== 'string' || !value.helperName) errors.push('manifest helper name is missing');
  return errors;
}

export function validateBuildManifest(
  raw: unknown,
  expected: BuildManifestValidationInput,
): string[] {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return ['build manifest is not a JSON object'];
  const manifest = raw as Partial<BuildManifest>;
  if (manifest.version !== expected.version) {
    errors.push(`build manifest version ${String(manifest.version)} does not match ${expected.version}`);
  }
  if (manifest.target !== expected.target.label) {
    errors.push(`build manifest target ${String(manifest.target)} does not match ${expected.target.label}`);
  }
  const expectedExecutable = bundledExecutableRelativePath(expected.target);
  if (manifest.executable !== expectedExecutable) {
    errors.push(`build manifest executable path ${String(manifest.executable)} does not match ${expectedExecutable}`);
  }
  if (typeof manifest.executableSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(manifest.executableSha256)) {
    errors.push('build manifest executable SHA-256 is missing or invalid');
  }
  if (typeof manifest.executableSize !== 'number' || !Number.isInteger(manifest.executableSize) || manifest.executableSize <= 0) {
    errors.push('build manifest executable size is missing or invalid');
  }
  if (manifest.extensionVersion !== expected.version) {
    errors.push(`build manifest extension version ${String(manifest.extensionVersion)} does not match ${expected.version}`);
  }
  if (manifest.extensionPublisher !== expected.extensionPublisher) {
    errors.push(`build manifest publisher ${String(manifest.extensionPublisher)} does not match ${expected.extensionPublisher}`);
  }
  if (manifest.extensionName !== expected.extensionName) {
    errors.push(`build manifest extension name ${String(manifest.extensionName)} does not match ${expected.extensionName}`);
  }
  if (manifest.vscodeEngine !== expected.vscodeEngine) {
    errors.push(`build manifest VS Code engine ${String(manifest.vscodeEngine)} does not match ${expected.vscodeEngine}`);
  }
  if (typeof manifest.unsignedDarwin !== 'boolean') {
    errors.push('build manifest unsignedDarwin flag is missing');
  }
  return errors;
}

function configurationSection(item: unknown): string {
  if (!item || typeof item !== 'object') return '';
  const section = (item as { section?: unknown }).section;
  return typeof section === 'string' ? section : '';
}

/**
 * The extension intentionally does not contribute server configuration values
 * through workspace/configuration. Returning empty objects for `gohtmlLsp`
 * sections keeps the project `.gohtml-lsp.json` layer canonical and avoids
 * leaking extension-only keys (`executable`, `helperPath`, `cacheDir`, etc.)
 * into the server config parser. Requests for unrelated sections (notably
 * `html.customData` from the embedded HTML service) are delegated to VS Code
 * defaults so embedded language services keep working.
 */
export function workspaceConfigurationResponse(items: unknown[], delegated?: unknown[]): unknown[] {
  return items.map((item, index) => {
    const section = configurationSection(item);
    if (section === 'gohtmlLsp' || section.startsWith('gohtmlLsp.')) return {};
    const value = delegated?.[index];
    if (value !== undefined) return value;
    if (section.endsWith('customData')) return [];
    return undefined;
  });
}

export function findExecutableOnPath(
  name: string,
  pathValue: string | undefined = process.env.PATH,
  platform: string = process.platform,
): string | undefined {
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  const names = platform === 'win32' && !/\.exe$/i.test(name) ? [`${name}.exe`, name] : [name];
  for (const dir of (pathValue ?? '').split(pathApi.delimiter)) {
    if (!dir) continue;
    for (const candidateName of names) {
      const candidate = pathApi.join(dir, candidateName);
      try {
        const stat = fs.statSync(candidate);
        if (!stat.isFile()) continue;
        if (platform !== 'win32') fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      } catch {
        // continue
      }
    }
  }
  return undefined;
}

export function selectPrimaryWorkspaceFolder<T extends { uri: { scheme: string } }>(
  folders: readonly T[] | undefined,
): { folder: T | undefined; multiRoot: boolean; unsupportedScheme: string | undefined } {
  if (!folders || folders.length === 0) return { folder: undefined, multiRoot: false, unsupportedScheme: undefined };
  const folder = folders[0];
  return {
    folder,
    multiRoot: folders.length > 1,
    unsupportedScheme: folder.uri.scheme !== 'file' ? folder.uri.scheme : undefined,
  };
}
