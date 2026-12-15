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

function pruneOldVersionCaches(manifest: PackagedManifest): void {
  const base = helperCacheBaseDir();
  try {
    for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === manifest.version) continue;
      fs.rmSync(path.join(base, entry.name), { recursive: true, force: true });
    }
  } catch {
    // Best-effort cache pruning.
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

    if (existingValid()) {
      if (process.platform !== 'win32') {
        try {
          fs.chmodSync(finalPath, 0o755);
        } catch {
          // best effort
        }
      }
      return { path: finalPath };
    }
    if (fs.existsSync(finalPath)) fs.rmSync(finalPath, { force: true });

    const tempPath = `${finalPath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    fs.writeFileSync(tempPath, sourceBytes, { mode: 0o755 });
    try {
      if (process.platform !== 'win32') fs.chmodSync(tempPath, 0o755);
      if (sha256Buffer(fs.readFileSync(tempPath)) !== manifest.helperSha256) {
        throw new Error('extracted helper checksum mismatch');
      }
      let lastError: unknown;
      for (let attempt = 0; attempt < 6; attempt++) {
        try {
          fs.renameSync(tempPath, finalPath);
          lastError = undefined;
          break;
        } catch (error) {
          lastError = error;
          if (existingValid()) {
            lastError = undefined;
            break;
          }
          const code = (error as NodeJS.ErrnoException).code;
          if ((code === 'EXDEV' || code === 'EPERM' || code === 'EBUSY' || code === 'EEXIST') && attempt < 5) {
            try {
              if (fs.existsSync(finalPath)) fs.rmSync(finalPath, { force: true });
            } catch {
              // retry after brief wait
            }
            sleepSync(25 * (attempt + 1));
            continue;
          }
          break;
        }
      }
      if (lastError) throw lastError;
    } finally {
      try {
        if (fs.existsSync(tempPath)) fs.rmSync(tempPath, { force: true });
      } catch {
        // ignore cleanup failure
      }
    }
    if (!existingValid()) throw new Error('extracted helper verification failed');
    pruneOldVersionCaches(manifest);
    return { path: finalPath };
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
  return files.sort();
}

export function readEmbeddedPluginFile(relativePath: string): Buffer {
  return fs.readFileSync(path.join(pluginRoot(), ...relativePath.split('/')));
}

export function extractEmbeddedPlugin(targetDir: string, force = false): { extracted: string[]; unchanged: string[] } {
  const root = pluginRoot();
  if (!fs.existsSync(root)) throw new Error(`embedded Neovim plugin not found at ${root}`);
  const files = listEmbeddedPluginFiles();
  if (files.length === 0) throw new Error('embedded Neovim plugin is empty');
  const destRoot = path.resolve(targetDir);
  if (fs.existsSync(destRoot) && !fs.statSync(destRoot).isDirectory()) {
    throw new Error(`plugin destination is not a directory: ${destRoot}`);
  }
  const conflicts: string[] = [];
  for (const relative of files) {
    const source = readEmbeddedPluginFile(relative);
    const dest = path.join(destRoot, ...relative.split('/'));
    if (fs.existsSync(dest)) {
      if (!fs.statSync(dest).isFile()) {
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
    const dest = path.join(destRoot, ...relative.split('/'));
    if (fs.existsSync(dest) && fs.statSync(dest).isFile() && fs.readFileSync(dest).equals(source)) {
      unchanged.push(relative);
      continue;
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, source);
    extracted.push(relative);
  }
  return { extracted, unchanged };
}
