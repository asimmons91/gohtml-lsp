import fs from 'node:fs';
import path from 'node:path';
import type { AdapterSettings, Delimiters, ProjectSettings } from '../../../protocol/src/index';

export interface FormatConfig {
  enabled: boolean;
  prettier: boolean;
  tabWidth: number;
  useTabs: boolean;
}

export interface DiagnosticsConfig {
  undefined: 'warning' | 'error' | 'off';
  escaping: 'warning' | 'error' | 'off';
}

export interface TemplateSetOverrideConfig {
  files: string[];
  dataType?: string;
  delimiters?: DelimitersConfig;
}

export interface DelimitersConfig {
  left: string;
  right: string;
}

export interface AdapterConfig extends AdapterSettings {
  disabled?: boolean;
  templateRoots?: string[];
  layoutDirs?: string[];
  partialDirs?: string[];
  dataType?: string;
}

export interface GohtmlConfig {
  templateRoots: string[];
  templateExtensions: string[];
  exclude: string[];
  templateSets: TemplateSetOverrideConfig[];
  dataTypes: Record<string, string>;
  tsconfig?: string | Record<string, unknown>;
  delimiters: DelimitersConfig;
  adapters: Record<string, AdapterConfig>;
  format: FormatConfig;
  diagnostics: DiagnosticsConfig;
  go: {
    buildTags: string[];
  };
  helper: {
    path?: string;
    timeoutMs: number;
  };
}

export interface ConfigIssue {
  level: 'warning' | 'error';
  message: string;
}

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends (infer U)[] ? U[] : T[K] extends Record<string, any> ? DeepPartial<T[K]> : T[K];
};

export interface ConfigLayerResult {
  config: DeepPartial<GohtmlConfig>;
  issues: ConfigIssue[];
}

export interface ResolvedConfig {
  config: GohtmlConfig;
  issues: ConfigIssue[];
  projectFile?: string;
}

export interface ConfigLayers {
  cli?: DeepPartial<GohtmlConfig> | ConfigLayerResult;
  initOptions?: unknown;
  projectFile?: ConfigLayerResult;
  workspaceSettings?: unknown;
}

export const DEFAULT_CONFIG: GohtmlConfig = {
  templateRoots: ['.'],
  templateExtensions: ['.gotmpl', '.gohtml', '.tmpl'],
  exclude: ['**/node_modules/**', '**/vendor/**', '**/.git/**', '**/.corpus/**'],
  templateSets: [],
  dataTypes: {},
  delimiters: { left: '{{', right: '}}' },
  adapters: {},
  format: {
    enabled: false,
    prettier: false,
    tabWidth: 2,
    useTabs: false,
  },
  diagnostics: {
    undefined: 'warning',
    escaping: 'warning',
  },
  go: {
    buildTags: [],
  },
  helper: {
    timeoutMs: 10_000,
  },
};

const TOP_LEVEL_KEYS = new Set([
  'templateRoots',
  'templateExtensions',
  'exclude',
  'templateSets',
  'dataTypes',
  'tsconfig',
  'delimiters',
  'adapters',
  'format',
  'diagnostics',
  'go',
  'helper',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function issue(level: ConfigIssue['level'], message: string): ConfigIssue {
  return { level, message };
}

function stringArray(value: unknown, field: string, issues: ConfigIssue[]): string[] | undefined {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    issues.push(issue('error', `${field} must be an array of strings; using default`));
    return undefined;
  }
  return value as string[];
}

function normalizeExtension(ext: string): string {
  const trimmed = ext.trim().toLowerCase();
  if (!trimmed) return trimmed;
  return trimmed.startsWith('.') ? trimmed : `.${trimmed}`;
}

export function parseDelimiters(value: unknown, field: string, issues: ConfigIssue[]): DelimitersConfig | undefined {
  if (!isRecord(value)) {
    issues.push(issue('error', `${field} must be an object with left and right; ignored`));
    return undefined;
  }
  if (typeof value.left !== 'string' || typeof value.right !== 'string') {
    issues.push(issue('error', `${field}.left and ${field}.right must be strings; ignored`));
    return undefined;
  }
  const left = value.left;
  const right = value.right;
  if (left === '' || right === '' || left === right || /\s/.test(left) || /\s/.test(right)) {
    issues.push(issue('error', `${field} must be two distinct non-empty delimiter strings without whitespace; ignored`));
    return undefined;
  }
  for (const key of Object.keys(value)) {
    if (key !== 'left' && key !== 'right') issues.push(issue('warning', `${field}: unknown field "${key}" ignored`));
  }
  return { left, right };
}

function parseAdapterSettings(value: unknown, field: string, issues: ConfigIssue[]): AdapterSettings | undefined {
  if (!isRecord(value)) {
    issues.push(issue('error', `${field} must be an object; ignored`));
    return undefined;
  }
  const out: AdapterSettings = {};
  for (const key of Object.keys(value)) {
    if (!['disabled', 'templateRoots', 'layoutDirs', 'partialDirs', 'dataType'].includes(key)) {
      issues.push(issue('warning', `${field}: unknown field "${key}" ignored`));
    }
  }
  if (value.disabled !== undefined) {
    if (typeof value.disabled === 'boolean') out.disabled = value.disabled;
    else issues.push(issue('error', `${field}.disabled must be a boolean; ignored`));
  }
  for (const key of ['templateRoots', 'layoutDirs', 'partialDirs'] as const) {
    if (value[key] !== undefined) {
      const v = stringArray(value[key], `${field}.${key}`, issues);
      if (v) out[key] = v;
    }
  }
  if (value.dataType !== undefined) {
    if (typeof value.dataType === 'string' && value.dataType.trim() !== '') out.dataType = value.dataType;
    else issues.push(issue('error', `${field}.dataType must be a non-empty string; ignored`));
  }
  return out;
}

/** Validate a raw JSON object from any config layer. Invalid fields are dropped with an error issue. */
export function parseConfigObject(raw: unknown, source = 'config'): ConfigLayerResult {
  const issues: ConfigIssue[] = [];
  const out: DeepPartial<GohtmlConfig> = {};
  if (raw === undefined || raw === null) return { config: out, issues };
  if (!isRecord(raw)) {
    issues.push(issue('error', `${source} must be a JSON object; ignoring layer`));
    return { config: out, issues };
  }
  for (const key of Object.keys(raw)) {
    if (!TOP_LEVEL_KEYS.has(key)) {
      issues.push(issue('warning', `${source}: unknown field "${key}" ignored`));
    }
  }
  if (raw.templateRoots !== undefined) {
    const v = stringArray(raw.templateRoots, `${source}.templateRoots`, issues);
    if (v) out.templateRoots = v;
  }
  if (raw.templateExtensions !== undefined) {
    const v = stringArray(raw.templateExtensions, `${source}.templateExtensions`, issues);
    if (v) out.templateExtensions = v.map(normalizeExtension).filter(Boolean);
  }
  if (raw.exclude !== undefined) {
    const v = stringArray(raw.exclude, `${source}.exclude`, issues);
    if (v) out.exclude = v;
  }
  if (raw.templateSets !== undefined) {
    if (!Array.isArray(raw.templateSets)) {
      issues.push(issue('error', `${source}.templateSets must be an array; using default`));
    } else {
      const sets: TemplateSetOverrideConfig[] = [];
      for (const [index, entry] of raw.templateSets.entries()) {
        if (!isRecord(entry)) {
          issues.push(issue('error', `${source}.templateSets[${index}] must be an object; entry ignored`));
          continue;
        }
        const files = stringArray(entry.files, `${source}.templateSets[${index}].files`, issues);
        if (!files) continue;
        const set: TemplateSetOverrideConfig = { files };
        if (entry.dataType !== undefined) {
          if (typeof entry.dataType !== 'string') {
            issues.push(issue('error', `${source}.templateSets[${index}].dataType must be a string; field ignored`));
          } else {
            set.dataType = entry.dataType;
          }
        }
        if (entry.delimiters !== undefined) {
          const delims = parseDelimiters(entry.delimiters, `${source}.templateSets[${index}].delimiters`, issues);
          if (delims) set.delimiters = delims;
        }
        sets.push(set);
      }
      out.templateSets = sets;
    }
  }
  if (raw.dataTypes !== undefined) {
    if (!isRecord(raw.dataTypes) || Object.values(raw.dataTypes).some((v) => typeof v !== 'string')) {
      issues.push(issue('error', `${source}.dataTypes must be an object of strings; using default`));
    } else {
      out.dataTypes = { ...(raw.dataTypes as Record<string, string>) };
    }
  }
  if (raw.tsconfig !== undefined) {
    if (typeof raw.tsconfig === 'string' || isRecord(raw.tsconfig)) {
      out.tsconfig = raw.tsconfig as string | Record<string, unknown>;
    } else {
      issues.push(issue('error', `${source}.tsconfig must be a string path or an object; field ignored`));
    }
  }
  if (raw.delimiters !== undefined) {
    const delims = parseDelimiters(raw.delimiters, `${source}.delimiters`, issues);
    if (delims) out.delimiters = delims;
  }
  if (raw.adapters !== undefined) {
    if (!isRecord(raw.adapters)) {
      issues.push(issue('error', `${source}.adapters must be an object; using defaults`));
    } else {
      const adapters: Record<string, AdapterSettings> = {};
      for (const [name, value] of Object.entries(raw.adapters)) {
        if (!['hugo', 'gin', 'echo', 'fiber'].includes(name)) {
          issues.push(issue('warning', `${source}.adapters: unknown adapter "${name}" ignored`));
          continue;
        }
        const settings = parseAdapterSettings(value, `${source}.adapters.${name}`, issues);
        if (settings) adapters[name] = settings;
      }
      out.adapters = adapters;
    }
  }
  if (raw.format !== undefined) {
    if (!isRecord(raw.format)) {
      issues.push(issue('error', `${source}.format must be an object; using defaults`));
    } else {
      const format: Partial<FormatConfig> = {};
      for (const key of Object.keys(raw.format)) {
        if (!['enabled', 'prettier', 'tabWidth', 'useTabs'].includes(key)) {
          issues.push(issue('warning', `${source}.format: unknown field "${key}" ignored`));
        }
      }
      if (raw.format.enabled !== undefined) {
        if (typeof raw.format.enabled === 'boolean') format.enabled = raw.format.enabled;
        else issues.push(issue('error', `${source}.format.enabled must be a boolean; ignored`));
      }
      if (raw.format.prettier !== undefined) {
        if (typeof raw.format.prettier === 'boolean') format.prettier = raw.format.prettier;
        else issues.push(issue('error', `${source}.format.prettier must be a boolean; ignored`));
      }
      if (raw.format.tabWidth !== undefined) {
        if (typeof raw.format.tabWidth === 'number' && Number.isInteger(raw.format.tabWidth) && raw.format.tabWidth > 0 && raw.format.tabWidth <= 16) {
          format.tabWidth = raw.format.tabWidth;
        } else {
          issues.push(issue('error', `${source}.format.tabWidth must be an integer from 1 to 16; ignored`));
        }
      }
      if (raw.format.useTabs !== undefined) {
        if (typeof raw.format.useTabs === 'boolean') format.useTabs = raw.format.useTabs;
        else issues.push(issue('error', `${source}.format.useTabs must be a boolean; ignored`));
      }
      out.format = format;
    }
  }
  if (raw.diagnostics !== undefined) {
    if (!isRecord(raw.diagnostics)) {
      issues.push(issue('error', `${source}.diagnostics must be an object; using defaults`));
    } else {
      const diagnostics: Partial<DiagnosticsConfig> = {};
      if (raw.diagnostics.undefined !== undefined) {
        if (raw.diagnostics.undefined === 'warning' || raw.diagnostics.undefined === 'error' || raw.diagnostics.undefined === 'off') {
          diagnostics.undefined = raw.diagnostics.undefined;
        } else {
          issues.push(issue('error', `${source}.diagnostics.undefined must be "warning", "error", or "off"; ignored`));
        }
      }
      if (raw.diagnostics.escaping !== undefined) {
        if (raw.diagnostics.escaping === 'warning' || raw.diagnostics.escaping === 'error' || raw.diagnostics.escaping === 'off') {
          diagnostics.escaping = raw.diagnostics.escaping;
        } else {
          issues.push(issue('error', `${source}.diagnostics.escaping must be "warning", "error", or "off"; ignored`));
        }
      }
      for (const key of Object.keys(raw.diagnostics)) {
        if (key !== 'undefined' && key !== 'escaping') issues.push(issue('warning', `${source}.diagnostics: unknown field "${key}" ignored`));
      }
      out.diagnostics = diagnostics;
    }
  }
  if (raw.go !== undefined) {
    if (!isRecord(raw.go)) {
      issues.push(issue('error', `${source}.go must be an object; using defaults`));
    } else {
      const go: { buildTags?: string[] } = {};
      if (raw.go.buildTags !== undefined) {
        const v = stringArray(raw.go.buildTags, `${source}.go.buildTags`, issues);
        if (v) go.buildTags = v;
      }
      for (const key of Object.keys(raw.go)) {
        if (key !== 'buildTags') issues.push(issue('warning', `${source}.go: unknown field "${key}" ignored`));
      }
      out.go = go;
    }
  }
  if (raw.helper !== undefined) {
    if (!isRecord(raw.helper)) {
      issues.push(issue('error', `${source}.helper must be an object; using defaults`));
    } else {
      const helper: Partial<GohtmlConfig['helper']> = {};
      if (raw.helper.path !== undefined) {
        if (typeof raw.helper.path === 'string' && raw.helper.path.trim() !== '') helper.path = raw.helper.path;
        else issues.push(issue('error', `${source}.helper.path must be a non-empty string; ignored`));
      }
      if (raw.helper.timeoutMs !== undefined) {
        if (typeof raw.helper.timeoutMs === 'number' && Number.isFinite(raw.helper.timeoutMs) && raw.helper.timeoutMs > 0) helper.timeoutMs = raw.helper.timeoutMs;
        else issues.push(issue('error', `${source}.helper.timeoutMs must be a positive number; ignored`));
      }
      for (const key of Object.keys(raw.helper)) {
        if (!['path', 'timeoutMs'].includes(key)) issues.push(issue('warning', `${source}.helper: unknown field "${key}" ignored`));
      }
      out.helper = helper;
    }
  }
  return { config: out, issues };
}

function deepMerge<T extends Record<string, any>>(base: T, override: DeepPartial<T>): T {
  const result: Record<string, any> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) continue;
    const current = result[key];
    if (isRecord(value) && isRecord(current) && !Array.isArray(value) && !Array.isArray(current)) {
      result[key] = deepMerge(current, value);
    } else {
      result[key] = value;
    }
  }
  return result as T;
}

/** Resolve config layers from lowest to highest precedence. */
export function resolveConfig(layers: ConfigLayers): ResolvedConfig {
  const issues: ConfigIssue[] = [];
  let config: GohtmlConfig = structuredClone(DEFAULT_CONFIG);

  const apply = (candidate: unknown, source: string) => {
    if (candidate === undefined || candidate === null) return;
    let layer: ConfigLayerResult;
    if (isRecord(candidate) && 'config' in candidate && 'issues' in candidate) {
      layer = candidate as unknown as ConfigLayerResult;
    } else {
      layer = parseConfigObject(candidate, source);
    }
    issues.push(...layer.issues);
    config = deepMerge(config, layer.config as DeepPartial<GohtmlConfig>);
  };

  apply(layers.workspaceSettings, 'workspace/configuration');
  apply(layers.projectFile, 'project file');
  apply(layers.initOptions, 'initializationOptions');
  apply(layers.cli, 'CLI');

  // Keep only unique extensions after merge.
  config.templateExtensions = [...new Set(config.templateExtensions.map(normalizeExtension).filter(Boolean))];
  return { config, issues };
}

/** Read and validate .gohtml-lsp.json from a directory. Missing file is not an error. */
export function loadProjectConfigFile(rootPath: string, explicitPath?: string): ConfigLayerResult & { file?: string } {
  const file = explicitPath ? path.resolve(rootPath, explicitPath) : path.join(rootPath, '.gohtml-lsp.json');
  if (!fs.existsSync(file)) return { config: {}, issues: [] };
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { ...parseConfigObject(raw, path.basename(file)), file };
  } catch (error) {
    return {
      config: {},
      issues: [issue('error', `failed to parse ${file}: ${error instanceof Error ? error.message : String(error)}; using defaults`)],
      file,
    };
  }
}

export function configAllowsExtension(config: GohtmlConfig, filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return config.templateExtensions.some((ext) => lower.endsWith(ext));
}

export function toProjectSettings(config: GohtmlConfig): ProjectSettings {
  return {
    templateExtensions: config.templateExtensions,
    templateRoots: config.templateRoots,
    exclude: config.exclude,
    templateSets: config.templateSets.map((set) => ({
      files: set.files,
      dataType: set.dataType,
      delimiters: set.delimiters,
    })),
    dataTypes: config.dataTypes,
    goBuildTags: config.go.buildTags,
    undefinedDiagnosticSeverity: config.diagnostics.undefined,
    escapingDiagnosticSeverity: config.diagnostics.escaping,
    delimiters: config.delimiters,
    adapters: config.adapters,
  };
}

function globToRegExp(pattern: string): RegExp {
  let out = '^';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*') {
      if (pattern[i + 1] === '*') {
        i++;
        if (pattern[i + 1] === '/') {
          i++;
          out += '(?:.*/)?';
        } else {
          out += '.*';
        }
      } else {
        out += '[^/]*';
      }
    } else if (c === '?') {
      out += '[^/]';
    } else if (/[.+^${}()|[\]\\]/.test(c)) {
      out += `\\${c}`;
    } else {
      out += c;
    }
  }
  out += '$';
  return new RegExp(out);
}

function configPatternMatches(rootPath: string, filePath: string, pattern: string): boolean {
  const normalizedPattern = pattern.replace(/\\/g, '/');
  const rel = path.relative(rootPath, filePath).replace(/\\/g, '/');
  const base = path.basename(filePath);
  return globToRegExp(normalizedPattern).test(rel) || globToRegExp(normalizedPattern).test(base) || normalizedPattern === rel || normalizedPattern === base;
}

/** Resolve delimiters for a file, honoring per-template-set overrides. */
export function delimitersForFile(config: GohtmlConfig, filePath: string, rootPath: string): DelimitersConfig {
  for (const set of config.templateSets) {
    if (!set.delimiters) continue;
    if (set.files.some((pattern) => configPatternMatches(rootPath, filePath, pattern))) {
      return { ...set.delimiters };
    }
  }
  return { left: config.delimiters.left, right: config.delimiters.right };
}

export interface ParsedCliArgs {
  configPath?: string;
  help: boolean;
  version: boolean;
  extractPlugin?: string;
  force: boolean;
  printHelperPath: boolean;
  printManifest: boolean;
}

export function parseCliArgs(argv: string[]): ParsedCliArgs {
  let configPath: string | undefined;
  let help = false;
  let version = false;
  let extractPlugin: string | undefined;
  let force = false;
  let printHelperPath = false;
  let printManifest = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--config' || arg === '-c') {
      configPath = argv[++i];
    } else if (arg.startsWith('--config=')) {
      configPath = arg.slice('--config='.length);
    } else if (arg === '--extract-plugin') {
      const next = argv[i + 1];
      if (next !== undefined && next !== '' && !next.startsWith('-')) {
        extractPlugin = next;
        i++;
      } else {
        // Do not consume another option as a directory name; --force and other
        // flags remain independent, and the CLI reports the missing directory.
        extractPlugin = '';
      }
    } else if (arg.startsWith('--extract-plugin=')) {
      extractPlugin = arg.slice('--extract-plugin='.length);
    } else if (arg === '--force') {
      force = true;
    } else if (arg === '--print-helper-path') {
      printHelperPath = true;
    } else if (arg === '--print-manifest') {
      printManifest = true;
    } else if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--version' || arg === '-v') {
      version = true;
    }
    // --stdio and unknown editor plumbing flags are ignored by the LSP stdio transport.
  }
  return { configPath, help, version, extractPlugin, force, printHelperPath, printManifest };
}

export interface ConfigManagerOptions {
  rootPath: string;
  cli?: DeepPartial<GohtmlConfig> | ConfigLayerResult;
  initOptions?: unknown;
  configPath?: string;
  workspaceSettings?: unknown;
}

/** Holds the resolved config for one workspace and reloads it on demand. */
export class ConfigManager {
  private resolved: ResolvedConfig;
  private cli?: DeepPartial<GohtmlConfig> | ConfigLayerResult;
  private initOptions?: unknown;
  private workspaceSettings?: unknown;
  private configPath?: string;

  constructor(private readonly options: ConfigManagerOptions) {
    this.cli = options.cli;
    this.initOptions = options.initOptions;
    this.workspaceSettings = options.workspaceSettings;
    this.configPath = options.configPath;
    this.resolved = this.load();
  }

  private load(): ResolvedConfig {
    const projectFile = loadProjectConfigFile(this.options.rootPath, this.configPath);
    const result = resolveConfig({
      cli: this.cli,
      initOptions: this.initOptions,
      projectFile,
      workspaceSettings: this.workspaceSettings,
    });
    return { ...result, projectFile: projectFile.file };
  }

  reload(): ResolvedConfig {
    this.resolved = this.load();
    return this.resolved;
  }

  get rootPath(): string {
    return this.options.rootPath;
  }

  get config(): GohtmlConfig {
    return this.resolved.config;
  }

  get issues(): ConfigIssue[] {
    return this.resolved.issues;
  }

  get projectFile(): string | undefined {
    return this.resolved.projectFile;
  }

  setWorkspaceSettings(settings: unknown): ResolvedConfig {
    this.workspaceSettings = settings;
    return this.reload();
  }
}
