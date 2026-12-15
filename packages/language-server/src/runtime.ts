import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isSea } from 'node:sea';

export interface PackagedManifest {
  version: string;
  target: string;
  nodeVersion: string;
  nodeBinarySha256: string;
  helperSha256: string;
  helperName: string;
  typescriptVersion?: string;
}

let manifestCache: PackagedManifest | undefined;
let manifestRead = false;

export function isPackagedSea(): boolean {
  return isSea();
}

export function packagedRoot(): string | undefined {
  if (!isSea()) return undefined;
  return path.dirname(fileURLToPath(import.meta.url));
}

export function readPackagedManifest(): PackagedManifest | undefined {
  if (!isSea()) return undefined;
  if (manifestRead) return manifestCache;
  manifestRead = true;
  const root = packagedRoot();
  if (!root) return undefined;
  const file = path.join(root, 'asset-manifest.json');
  manifestCache = JSON.parse(fs.readFileSync(file, 'utf8')) as PackagedManifest;
  return manifestCache;
}

function sha256Buffer(data: Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export function helperCacheBaseDir(): string {
  if (process.env.GOHTML_CACHE_DIR) return path.resolve(process.env.GOHTML_CACHE_DIR);
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(local, 'gohtml-lsp');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Caches', 'gohtml-lsp');
  }
  const xdg = process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
  return path.join(xdg, 'gohtml-lsp');
}

export function embeddedHelperCachePath(manifest: PackagedManifest): string {
  return path.join(helperCacheBaseDir(), manifest.version, manifest.target, manifest.helperSha256, manifest.helperName);
}

const CACHE_VERSION_RE = /^\d+\.\d+\.\d+(?:-rc\.\d+)?$/;
const CACHE_LOCK_NAME = '.gohtml-lsp-cache.lock';
const STALE_CACHE_AGE_MS = 24 * 60 * 60 * 1000;

function containsLockFile(dir: string): boolean {
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.endsWith('.lock')) return true;
      if (entry.isDirectory() && containsLockFile(path.join(dir, entry.name))) return true;
    }
  } catch {
    // If a directory cannot be inspected, treat it as busy/unknown and skip pruning.
    return true;
  }
  return false;
}

function pruneStaleCacheDir(dir: string): void {
  try {
    const stat = fs.statSync(dir);
    if (Date.now() - stat.mtimeMs < STALE_CACHE_AGE_MS) return;
    if (containsLockFile(dir)) return;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // Per-entry best effort so one locked/stale entry cannot block others.
  }
}

function pruneOldVersionCaches(manifest: PackagedManifest): void {
  const base = helperCacheBaseDir();
  let baseEntries: fs.Dirent[];
  try {
    baseEntries = fs.readdirSync(base, { withFileTypes: true });
  } catch {
    return;
  }
  // Only touch directories that look like gohtml-lsp versions so a shared
  // GOHTML_CACHE_DIR override cannot cause unrelated user data to be deleted.
  for (const entry of baseEntries) {
    if (!entry.isDirectory() || entry.name === manifest.version || !CACHE_VERSION_RE.test(entry.name)) continue;
    pruneStaleCacheDir(path.join(base, entry.name));
  }
  const versionDir = path.join(base, manifest.version);
  try {
    for (const entry of fs.readdirSync(versionDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === manifest.target) continue;
      pruneStaleCacheDir(path.join(versionDir, entry.name));
    }
  } catch {
    // Version/target directory may not exist yet or may be concurrently removed.
  }
  const targetDir = path.join(versionDir, manifest.target);
  try {
    for (const entry of fs.readdirSync(targetDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === manifest.helperSha256) continue;
      pruneStaleCacheDir(path.join(targetDir, entry.name));
    }
  } catch {
    // Target/hash directory may not exist yet or may be concurrently removed.
  }
}

function walkRelativeFiles(root: string, prefix = ''): string[] {
  const files: string[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) files.push(...walkRelativeFiles(full, relative));
    else if (entry.isFile()) files.push(relative);
  }
  return files.sort();
}

export interface ExtractedTypescriptLibResult {
  path?: string;
  error?: string;
}

/**
 * Extract embedded TypeScript SDK assets to the real filesystem cache for SEA
 * runs. TypeScript's compiler host resolves default lib files from filesystem
 * paths, which is unreliable for VFS paths on Windows in particular.
 */
export function resolveExtractedTypescriptLib(): ExtractedTypescriptLibResult | undefined {
  if (!isSea()) return undefined;
  let manifest: PackagedManifest | undefined;
  try {
    manifest = readPackagedManifest();
    if (!manifest) throw new Error('embedded asset manifest missing');
    const root = packagedRoot();
    if (!root) throw new Error('packaged root unavailable');
    const sourceDir = path.join(root, 'node_modules', 'typescript', 'lib');
    if (!fs.existsSync(path.join(sourceDir, 'typescript.js'))) {
      throw new Error(`embedded TypeScript lib directory missing at ${sourceDir}`);
    }
    const tsVersion = manifest.typescriptVersion ?? 'unknown';
    const cacheRoot = path.join(helperCacheBaseDir(), 'typescript');
    const targetDir = path.join(cacheRoot, `${manifest.version}-ts${tsVersion}`);
    const markerPath = path.join(targetDir, '.gohtml-lsp-typescript.json');
    const cacheValid = (): boolean => {
      try {
        const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8')) as {
          version?: string;
          typescriptVersion?: string;
          files?: Array<{ path: string; size: number }>;
        };
        if (marker.version !== manifest!.version || marker.typescriptVersion !== tsVersion || !Array.isArray(marker.files)) return false;
        for (const file of marker.files) {
          const stat = fs.lstatSync(path.join(targetDir, ...file.path.split('/')));
          if (!stat.isFile() || stat.size !== file.size) return false;
        }
        return true;
      } catch {
        return false;
      }
    };
    if (cacheValid()) return { path: targetDir };
    const releaseLock = acquireExtractionLock();
    let tempDir: string | undefined;
    try {
      if (cacheValid()) return { path: targetDir };
      tempDir = `${targetDir}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
      fs.rmSync(tempDir, { recursive: true, force: true });
      const files = walkRelativeFiles(sourceDir);
      const markerFiles: Array<{ path: string; size: number }> = [];
      for (const relative of files) {
        const data = fs.readFileSync(path.join(sourceDir, ...relative.split('/')));
        const destination = path.join(tempDir, ...relative.split('/'));
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        fs.writeFileSync(destination, data);
        markerFiles.push({ path: relative, size: data.length });
      }
      fs.writeFileSync(path.join(tempDir, '.gohtml-lsp-typescript.json'), `${JSON.stringify({ version: manifest.version, typescriptVersion: tsVersion, files: markerFiles }, null, 2)}\n`, 'utf8');
      if (fs.existsSync(targetDir)) fs.rmSync(targetDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      fs.renameSync(tempDir, targetDir);
      tempDir = undefined;
      if (!cacheValid()) throw new Error('extracted TypeScript SDK verification failed');
      try {
        for (const entry of fs.readdirSync(cacheRoot, { withFileTypes: true })) {
          if (!entry.isDirectory() || path.join(cacheRoot, entry.name) === targetDir) continue;
          pruneStaleCacheDir(path.join(cacheRoot, entry.name));
        }
      } catch {
        // best effort pruning
      }
      return { path: targetDir };
    } finally {
      if (tempDir) {
        try {
          fs.rmSync(tempDir, { recursive: true, force: true });
        } catch {
          // ignore cleanup failure
        }
      }
      releaseLock();
    }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

function acquireExtractionLock(): () => void {
  const base = helperCacheBaseDir();
  fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  const lockPath = path.join(base, CACHE_LOCK_NAME);
  const started = Date.now();
  for (;;) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      fs.writeSync(fd, `${process.pid}\n${Date.now()}\n`);
      return () => {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore close failures
        }
        try {
          fs.rmSync(lockPath, { force: true });
        } catch {
          // ignore cleanup failures
        }
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      try {
        const stat = fs.statSync(lockPath);
        if (Date.now() - stat.mtimeMs > 10_000) fs.rmSync(lockPath, { force: true });
      } catch {
        // lock may have disappeared; retry immediately
      }
      if (Date.now() - started > 20_000) {
        throw new Error('timed out waiting for helper extraction lock');
      }
      sleepSync(25);
    }
  }
}

export interface EmbeddedHelperResult {
  path: string;
  error?: string;
}

/** Extract the embedded helper for a packaged SEA executable to the per-user cache. */
export function resolveEmbeddedHelper(): EmbeddedHelperResult | undefined {
  if (!isSea()) return undefined;
  let manifest: PackagedManifest | undefined;
  try {
    manifest = readPackagedManifest();
    if (!manifest) throw new Error('embedded asset manifest missing');
    const root = packagedRoot();
    if (!root) throw new Error('packaged root unavailable');
    const sourcePath = path.join(root, 'helper', manifest.helperName);
    const sourceBytes = fs.readFileSync(sourcePath);
    if (sha256Buffer(sourceBytes) !== manifest.helperSha256) {
      throw new Error(`embedded helper checksum mismatch for ${manifest.helperName}`);
    }
    const finalPath = embeddedHelperCachePath(manifest);
    const cacheDir = path.dirname(finalPath);
    fs.mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
    try {
      fs.chmodSync(cacheDir, 0o700);
    } catch {
      // best effort on platforms without Unix mode support
    }

    const existingValid = (): boolean => {
      try {
        if (!fs.existsSync(finalPath)) return false;
        const existing = fs.readFileSync(finalPath);
        return sha256Buffer(existing) === manifest!.helperSha256;
      } catch {
        return false;
      }
    };

    const markExecutable = () => {
      if (process.platform !== 'win32') {
        try {
          fs.chmodSync(finalPath, 0o755);
        } catch {
          // best effort
        }
      }
    };

    if (existingValid()) {
      markExecutable();
      const releasePruneLock = acquireExtractionLock();
      try {
        pruneOldVersionCaches(manifest);
      } finally {
        releasePruneLock();
      }
      return { path: finalPath };
    }

    const releaseLock = acquireExtractionLock();
    const tempPath = `${finalPath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    try {
      if (existingValid()) {
        markExecutable();
        pruneOldVersionCaches(manifest);
        return { path: finalPath };
      }
      fs.writeFileSync(tempPath, sourceBytes, { mode: 0o755 });
      if (process.platform !== 'win32') fs.chmodSync(tempPath, 0o755);
      if (sha256Buffer(fs.readFileSync(tempPath)) !== manifest.helperSha256) {
        throw new Error('extracted helper checksum mismatch');
      }

      let installed = false;
      let lastError: unknown;
      for (let attempt = 0; attempt < 8; attempt++) {
        if (existingValid()) {
          installed = true;
          break;
        }
        try {
          // POSIX rename atomically replaces; Windows can fail when destination exists.
          fs.renameSync(tempPath, finalPath);
          installed = true;
          break;
        } catch (error) {
          if (existingValid()) {
            installed = true;
            break;
          }
          lastError = error;
          const code = (error as NodeJS.ErrnoException).code;
          if ((code === 'EXDEV' || code === 'EPERM' || code === 'EBUSY' || code === 'EEXIST' || code === 'EACCES') && attempt < 7) {
            try {
              // Re-check immediately before removing anything; only remove an invalid file.
              if (fs.existsSync(finalPath) && !existingValid()) fs.rmSync(finalPath, { force: true });
            } catch {
              // retry after brief wait
            }
            sleepSync(25 * (attempt + 1));
            continue;
          }
          break;
        }
      }
      if (!installed) throw lastError ?? new Error('failed to install extracted helper');
      if (!existingValid()) throw new Error('extracted helper verification failed');
      markExecutable();
      pruneOldVersionCaches(manifest);
      return { path: finalPath };
    } finally {
      try {
        if (fs.existsSync(tempPath)) fs.rmSync(tempPath, { force: true });
      } catch {
        // ignore cleanup failure
      }
      releaseLock();
    }
  } catch (error) {
    const fallbackPath = manifest ? embeddedHelperCachePath(manifest) : path.join(helperCacheBaseDir(), 'gohtml-go-helper');
    return { path: fallbackPath, error: error instanceof Error ? error.message : String(error) };
  }
}

function pluginRoot(): string {
  if (isSea()) {
    const root = packagedRoot();
    if (!root) throw new Error('packaged root unavailable');
    return path.join(root, 'plugin');
  }
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '..', '..', '..', 'packages', 'nvim');
}

function projectLicenseSource(): string {
  if (isSea()) {
    const root = packagedRoot();
    if (!root) throw new Error('packaged root unavailable');
    return path.join(root, 'LICENSE');
  }
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'LICENSE');
}

export function listEmbeddedPluginFiles(): string[] {
  const root = pluginRoot();
  const files: string[] = [];
  const walk = (dir: string, prefix: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, rel);
      else if (entry.isFile()) files.push(rel);
    }
  };
  if (fs.existsSync(root)) walk(root, '');
  if (!files.includes('LICENSE')) files.push('LICENSE');
  return files.sort();
}

export function readEmbeddedPluginFile(relativePath: string): Buffer {
  if (relativePath === 'LICENSE') return fs.readFileSync(projectLicenseSource());
  return fs.readFileSync(path.join(pluginRoot(), ...relativePath.split('/')));
}

function lstatOrUndefined(file: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function inspectPluginDestination(destRoot: string, relative: string): { dest: string; parentExists: boolean } {
  const parts = relative.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..')) {
    throw new Error(`invalid embedded plugin path: ${relative}`);
  }
  let current = destRoot;
  for (let i = 0; i < parts.length - 1; i++) {
    current = path.join(current, parts[i]);
    const stat = lstatOrUndefined(current);
    if (!stat) return { dest: path.join(destRoot, ...parts), parentExists: false };
    if (stat.isSymbolicLink()) {
      throw new Error(`plugin destination contains a symlink at ${path.relative(destRoot, current)}; refusing to write outside ${destRoot}`);
    }
    if (!stat.isDirectory()) {
      throw new Error(`plugin destination path component is not a directory: ${path.relative(destRoot, current)}`);
    }
  }
  return { dest: path.join(destRoot, ...parts), parentExists: true };
}

export function extractEmbeddedPlugin(targetDir: string, force = false): { extracted: string[]; unchanged: string[] } {
  const root = pluginRoot();
  if (!fs.existsSync(root)) throw new Error(`embedded Neovim plugin not found at ${root}`);
  const files = listEmbeddedPluginFiles();
  if (files.length === 0) throw new Error('embedded Neovim plugin is empty');
  const destRoot = path.resolve(targetDir);
  const destRootStat = lstatOrUndefined(destRoot);
  if (destRootStat) {
    if (destRootStat.isSymbolicLink()) throw new Error(`plugin destination is a symlink: ${destRoot}`);
    if (!destRootStat.isDirectory()) throw new Error(`plugin destination is not a directory: ${destRoot}`);
  }
  const conflicts: string[] = [];
  for (const relative of files) {
    const source = readEmbeddedPluginFile(relative);
    const { dest, parentExists } = inspectPluginDestination(destRoot, relative);
    const stat = parentExists ? lstatOrUndefined(dest) : undefined;
    if (stat) {
      if (stat.isSymbolicLink()) {
        throw new Error(`plugin destination contains a symlink at ${relative}; refusing to write outside ${destRoot}`);
      }
      if (!stat.isFile()) {
        conflicts.push(relative);
        continue;
      }
      const existing = fs.readFileSync(dest);
      if (!existing.equals(source)) conflicts.push(relative);
    }
  }
  if (conflicts.length > 0 && !force) {
    throw new Error(
      `plugin destination contains differing files (${conflicts.slice(0, 5).join(', ')}${conflicts.length > 5 ? ', ...' : ''}); pass --force to overwrite`,
    );
  }
  const extracted: string[] = [];
  const unchanged: string[] = [];
  for (const relative of files) {
    const source = readEmbeddedPluginFile(relative);
    const { dest, parentExists } = inspectPluginDestination(destRoot, relative);
    const stat = parentExists ? lstatOrUndefined(dest) : undefined;
    if (stat) {
      if (stat.isSymbolicLink()) {
        throw new Error(`plugin destination contains a symlink at ${relative}; refusing to write outside ${destRoot}`);
      }
      if (!stat.isFile()) throw new Error(`plugin destination contains a non-file entry: ${relative}`);
      if (fs.readFileSync(dest).equals(source)) {
        unchanged.push(relative);
        continue;
      }
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, source);
    extracted.push(relative);
  }
  return { extracted, unchanged };
}
