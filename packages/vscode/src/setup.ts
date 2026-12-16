export type SetupCheckLevel = 'ok' | 'warn' | 'error';

export interface SetupCheck {
  level: SetupCheckLevel;
  message: string;
}

export interface SetupReportInput {
  extensionVersion: string;
  target: string;
  executablePath: string;
  executableSource: 'bundled' | 'override';
  manifest?: Record<string, unknown>;
  manifestError?: string;
  helperPath?: string;
  helperError?: string;
  goVersion?: string;
  goError?: string;
  goplsPath?: string;
  configPath?: string;
  configStatus?: 'valid' | 'missing' | 'invalid';
  configError?: string;
  workspaceRoot?: string;
  multiRoot?: boolean;
  traceServer: string;
}

export function buildSetupChecks(input: SetupReportInput): SetupCheck[] {
  const checks: SetupCheck[] = [
    {
      level: 'ok',
      message: `Extension version: ${input.extensionVersion} (target ${input.target}; ${input.executableSource} executable)`,
    },
    {
      level: 'ok',
      message: `Server executable: ${input.executablePath}`,
    },
  ];
  if (input.manifestError) {
    checks.push({ level: 'error', message: `Server manifest check failed: ${input.manifestError}` });
  } else if (input.manifest) {
    const version = typeof input.manifest.version === 'string' ? input.manifest.version : 'unknown';
    const target = typeof input.manifest.target === 'string' ? input.manifest.target : 'unknown';
    const node = typeof input.manifest.nodeVersion === 'string' ? input.manifest.nodeVersion : 'unknown';
    const typescript = typeof input.manifest.typescriptVersion === 'string' ? input.manifest.typescriptVersion : 'unknown';
    checks.push({
      level: version === input.extensionVersion && target === input.target ? 'ok' : 'error',
      message: `Server manifest: gohtml-lsp ${version}, target ${target}, embedded Node ${node}, TypeScript ${typescript}`,
    });
  }
  if (input.helperError) {
    checks.push({ level: 'warn', message: `Embedded/custom helper extraction failed: ${input.helperError}` });
  } else if (input.helperPath) {
    checks.push({ level: 'ok', message: `Go helper path: ${input.helperPath}` });
  }
  if (input.goError) {
    checks.push({ level: 'warn', message: `Go toolchain check failed: ${input.goError}. Go 1.25–1.27 is required for Go semantic analysis; it is not installed automatically.` });
  } else if (input.goVersion) {
    checks.push({ level: 'ok', message: `Go toolchain: ${input.goVersion}` });
  }
  if (input.goplsPath) {
    checks.push({ level: 'ok', message: `gopls available on PATH: ${input.goplsPath}` });
  } else {
    checks.push({ level: 'warn', message: 'gopls was not found on PATH. Install it separately for ordinary .go files; gohtml-lsp never spawns or proxies gopls.' });
  }
  if (input.configStatus === 'valid') {
    checks.push({ level: 'ok', message: `Project config: ${input.configPath}` });
  } else if (input.configStatus === 'invalid') {
    checks.push({ level: 'error', message: `Project config is invalid: ${input.configPath}${input.configError ? ` (${input.configError})` : ''}` });
  } else if (input.configStatus === 'missing') {
    checks.push({ level: 'ok', message: `No .gohtml-lsp.json at ${input.configPath}; built-in defaults apply.` });
  }
  if (input.multiRoot) {
    checks.push({ level: 'warn', message: `Multiple workspace folders are open; gohtml-lsp supports single-root workspaces and uses ${input.workspaceRoot ?? 'the first folder'} only.` });
  }
  if (input.workspaceRoot) {
    checks.push({ level: 'ok', message: `Workspace root: ${input.workspaceRoot}` });
  }
  checks.push({
    level: 'ok',
    message: `.html opt-in: add \".html\" to templateExtensions and map HTML files to gotmpl in workspace files.associations (for example templates/**/*.html).`,
  });
  checks.push({ level: 'ok', message: `LSP trace setting: ${input.traceServer}` });
  return checks;
}

export function formatSetupReport(input: SetupReportInput): string {
  const checks = buildSetupChecks(input);
  return [
    'Go HTML Template LSP setup report',
    ...checks.map((check) => `[${check.level}] ${check.message}`),
  ].join('\n');
}
