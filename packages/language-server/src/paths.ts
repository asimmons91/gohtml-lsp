import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

/** Root of the language-server package (packages/language-server). */
export const SERVER_PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** Monorepo root; used by development scripts and tests. */
export const REPO_ROOT = path.resolve(SERVER_PACKAGE_ROOT, '..', '..');
export const FIXTURE_DIR = path.join(REPO_ROOT, 'fixtures', 'phase1');
export const CORPUS_DIR = path.join(REPO_ROOT, '.corpus');

export function resolveTypescriptLibDir(): string {
  try {
    return path.dirname(require.resolve('typescript/lib/typescript.js'));
  } catch {
    return path.join(SERVER_PACKAGE_ROOT, 'node_modules', 'typescript', 'lib');
  }
}

function isExecutable(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function findOnPath(binaryName: string): string | undefined {
  const pathEnv = process.env.PATH ?? '';
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, binaryName);
    if (isExecutable(candidate)) return candidate;
  }
  return undefined;
}

/**
 * Resolve the Go helper binary in the required order:
 * config.helper.path > GOHTML_HELPER_BIN > packaged primary-OS binary > PATH.
 * The repo-local dev binary is treated as the packaged primary-OS binary when
 * running from the workspace.
 */
export function resolveHelperBin(configPath?: string, projectRoot?: string): string {
  if (configPath) {
    const resolved = path.isAbsolute(configPath) ? configPath : path.resolve(projectRoot ?? process.cwd(), configPath);
    if (isExecutable(resolved)) return resolved;
    // Keep the configured path so the failure message names the user's choice.
    return resolved;
  }
  if (process.env.GOHTML_HELPER_BIN) return process.env.GOHTML_HELPER_BIN;
  const exe = process.platform === 'win32' ? 'gohtml-go-helper.exe' : 'gohtml-go-helper';
  const packaged = path.join(SERVER_PACKAGE_ROOT, 'bin', `${process.platform}-${process.arch}`, exe);
  if (isExecutable(packaged)) return packaged;
  const dev = path.join(REPO_ROOT, 'gohelper', 'bin', exe);
  if (isExecutable(dev)) return dev;
  const onPath = findOnPath(exe);
  if (onPath) return onPath;
  return packaged;
}
