import fs from 'node:fs';
import path from 'node:path';
import type { GohtmlConfig } from '../config';

export function defaultSyntheticTsconfig(config: GohtmlConfig): Record<string, any> {
  const templateGlobs = config.templateExtensions.map((ext) => `**/*${ext}`);
  return {
    compilerOptions: {
      target: 'ES2022',
      module: 'ESNext',
      moduleResolution: 'Bundler',
      strict: true,
      allowJs: true,
      checkJs: true,
      noEmit: true,
      skipLibCheck: true,
      lib: ['ES2022', 'DOM'],
      baseUrl: '.',
    },
    include: ['**/*.ts', '**/*.tsx', '**/*.js', '**/*.jsx', ...templateGlobs],
    exclude: ['node_modules', 'vendor', '.git', '.corpus'],
  };
}

function mergeTsconfig(base: Record<string, any>, override: Record<string, any>): Record<string, any> {
  return {
    ...base,
    ...override,
    compilerOptions: {
      ...(base.compilerOptions ?? {}),
      ...(override.compilerOptions ?? {}),
    },
  };
}

/**
 * Compute a synthetic tsconfig.json to serve from the workspace root when the
 * project has no tsconfig, or when .gohtml-lsp.json overrides the tsconfig
 * (string path or compiler-options object). Returns undefined to use the real
 * project tsconfig unchanged.
 */
export function computeSyntheticTsconfig(rootPath: string, config: GohtmlConfig): string | undefined {
  const defaults = defaultSyntheticTsconfig(config);
  if (typeof config.tsconfig === 'string') {
    const file = path.resolve(rootPath, config.tsconfig);
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error(`tsconfig override ${config.tsconfig} must contain a JSON object`);
    }
    return JSON.stringify(mergeTsconfig(defaults, parsed as Record<string, any>), null, 2);
  }
  if (config.tsconfig && typeof config.tsconfig === 'object') {
    return JSON.stringify(mergeTsconfig(defaults, config.tsconfig), null, 2);
  }
  if (fs.existsSync(path.join(rootPath, 'tsconfig.json'))) return undefined;
  return JSON.stringify(defaults, null, 2);
}
