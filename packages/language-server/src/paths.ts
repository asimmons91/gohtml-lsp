import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  embeddedHelperCachePath,
  isPackagedSea,
  packagedRoot,
  readPackagedManifest,
  resolveEmbeddedHelper,
  resolveExtractedTypescriptLib,
} from './runtime';

const require = createRequire(import.meta.url);

/** Root of the language-server package (packages/language-server). */
export const SERVER_PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** Monorepo root; used by development scripts and tests. */
export const REPO_ROOT = path.resolve(SERVER_PACKAGE_ROOT, '..', '..');
export const FIXTURE_DIR = path.join(REPO_ROOT, 'fixtures', 'phase1');
export const CORPUS_DIR = path.join(REPO_ROOT, '.corpus');

let embeddedHelperErrorLogged = false;

export function resolveTypescriptLibDir(): string {
  if (isPackagedSea()) {
    const extracted = resolveExtractedTypescriptLib();
    if (extracted?.path) return extracted.path;
    if (extracted?.error) {
      console.error(`[gohtml-lsp] embedded TypeScript SDK extraction failed: ${extracted.error}`);
    }
    const seaRoot = packagedRoot();
    if (seaRoot) return path.join(seaRoot, 'node_modules', 'typescript', 'lib');
  }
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
 * config.helper.path > GOHTML_HELPER_BIN > embedded packaged helper (V1.1 SEA)
 * > packaged primary-OS binary > PATH.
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
  if (isPackagedSea()) {
    const embedded = resolveEmbeddedHelper();
    if (embedded && !embedded.error) return embedded.path;
    if (embedded?.error && !embeddedHelperErrorLogged) {
      embeddedHelperErrorLogged = true;
      console.error(`[gohtml-lsp] embedded helper extraction failed: ${embedded.error}`);
    }
    const pathFallback = findOnPath(exe);
    if (pathFallback) return pathFallback;
    return embedded?.path ?? exe;
  }
  const platformLabel = `${process.platform}-${process.arch}`;
  const packaged = path.join(SERVER_PACKAGE_ROOT, 'bin', platformLabel, exe);
  if (isExecutable(packaged)) return packaged;
  const optional = optionalPlatformHelper(platformLabel, exe);
  if (optional && isExecutable(optional)) return optional;
  const dev = path.join(REPO_ROOT, 'gohelper', 'bin', exe);
  if (isExecutable(dev)) return dev;
  const onPath = findOnPath(exe);
  if (onPath) return onPath;
  return packaged;
}

/** Resolve the optional npm platform helper package for this host. */
export function optionalPlatformHelper(label: string, exe: string): string | undefined {
  try {
    const packageName = `@gohtml/helper-${label}`;
    const manifest = require.resolve(`${packageName}/package.json`);
    return path.join(path.dirname(manifest), 'bin', exe);
  } catch {
    return undefined;
  }
}

/** Candidate paths in helper discovery order (for diagnostics/tests). */
export function helperDiscoveryCandidates(configPath?: string, projectRoot?: string): string[] {
  const exe = process.platform === 'win32' ? 'gohtml-go-helper.exe' : 'gohtml-go-helper';
  const platformLabel = `${process.platform}-${process.arch}`;
  const out: string[] = [];
  if (configPath) out.push(path.isAbsolute(configPath) ? configPath : path.resolve(projectRoot ?? process.cwd(), configPath));
  if (process.env.GOHTML_HELPER_BIN) out.push(process.env.GOHTML_HELPER_BIN);
  if (isPackagedSea()) {
    try {
      const manifest = readPackagedManifest();
      if (manifest) out.push(embeddedHelperCachePath(manifest));
    } catch {
      // ignore manifest read failures in diagnostics
    }
  }
  out.push(path.join(SERVER_PACKAGE_ROOT, 'bin', platformLabel, exe));
  const optional = optionalPlatformHelper(platformLabel, exe);
  if (optional) out.push(optional);
  const dev = path.join(REPO_ROOT, 'gohelper', 'bin', exe);
  out.push(dev);
  const onPath = findOnPath(exe);
  if (onPath) out.push(onPath);
  return out;
}
