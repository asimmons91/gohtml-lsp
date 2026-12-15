import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const STALE_AGE_MS = 24 * 60 * 60 * 1000;
const VERSION_RE = /^\d+\.\d+\.\d+(?:-rc\.\d+)?$/;
const TARGET_RE = /^(?:linux|darwin|win32)-(?:x64|arm64)$/;
const HASH_RE = /^[a-f0-9]{64}$/;

export interface EnsureExecutableOptions {
  sourcePath: string;
  storageRoot: string;
  version: string;
  target: string;
  expectedSha256?: string;
  platform?: NodeJS.Platform;
  now?: () => number;
  log?: (message: string) => void;
}

export interface PruneBootstrapOptions {
  storageRoot: string;
  version: string;
  target: string;
  currentHash: string;
  now?: () => number;
  log?: (message: string) => void;
}

export function sha256File(file: string): string {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(file));
  return hash.digest('hex');
}

function isExecutableFile(file: string): boolean {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return false;
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function isRegularFile(file: string): boolean {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function validBootstrappedCopy(file: string, expectedHash: string, platform: NodeJS.Platform): boolean {
  if (!isRegularFile(file)) return false;
  if (platform !== 'win32' && !isExecutableFile(file)) return false;
  try {
    return sha256File(file) === expectedHash;
  } catch {
    return false;
  }
}

function pruneStaleBootstrapsInternal(options: PruneBootstrapOptions): void {
  const base = path.join(options.storageRoot, 'bin');
  const now = options.now?.() ?? Date.now();
  const stale = (dir: string): boolean => {
    try {
      const stat = fs.statSync(dir);
      return stat.isDirectory() && now - stat.mtimeMs >= STALE_AGE_MS;
    } catch {
      return false;
    }
  };
  const removeStale = (dir: string): void => {
    if (!stale(dir)) return;
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch (error) {
      options.log?.(`could not prune stale bootstrap directory ${dir}: ${String(error)}`);
    }
  };
  let versionEntries: fs.Dirent[];
  try {
    versionEntries = fs.readdirSync(base, { withFileTypes: true });
  } catch {
    return;
  }
  for (const versionEntry of versionEntries) {
    if (!versionEntry.isDirectory() || !VERSION_RE.test(versionEntry.name)) continue;
    const versionDir = path.join(base, versionEntry.name);
    if (versionEntry.name !== options.version) {
      removeStale(versionDir);
      continue;
    }
    let targetEntries: fs.Dirent[];
    try {
      targetEntries = fs.readdirSync(versionDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const targetEntry of targetEntries) {
      if (!targetEntry.isDirectory() || !TARGET_RE.test(targetEntry.name)) continue;
      const targetDir = path.join(versionDir, targetEntry.name);
      if (targetEntry.name !== options.target) {
        removeStale(targetDir);
        continue;
      }
      let hashEntries: fs.Dirent[];
      try {
        hashEntries = fs.readdirSync(targetDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const hashEntry of hashEntries) {
        if (!hashEntry.isDirectory() || !HASH_RE.test(hashEntry.name)) continue;
        if (hashEntry.name === options.currentHash) continue;
        removeStale(path.join(targetDir, hashEntry.name));
      }
    }
  }
}

export function pruneStaleBootstraps(options: PruneBootstrapOptions): void {
  pruneStaleBootstrapsInternal(options);
}

/**
 * On Unix, run the bundled executable directly when it is already executable;
 * otherwise bootstrap an atomic, version/target/hash-keyed copy into a
 * user-writable storage directory (never writing inside the extension install
 * directory or beside the source executable).
 */
export function ensureExecutable(options: EnsureExecutableOptions): string {
  const sourcePath = options.sourcePath;
  if (!isRegularFile(sourcePath)) {
    throw new Error(`gohtml-lsp executable not found: ${sourcePath}`);
  }
  const platform = options.platform ?? process.platform;
  const actualHash = options.expectedSha256 ? sha256File(sourcePath) : undefined;
  if (options.expectedSha256 && actualHash !== options.expectedSha256) {
    throw new Error('bundled gohtml-lsp executable hash does not match the packaged build manifest');
  }
  if (actualHash) {
    pruneStaleBootstrapsInternal({
      storageRoot: options.storageRoot,
      version: options.version,
      target: options.target,
      currentHash: actualHash,
      now: options.now,
      log: options.log,
    });
  }
  if (platform === 'win32') {
    return sourcePath;
  }
  if (isExecutableFile(sourcePath)) {
    return sourcePath;
  }

  const verifiedHash = actualHash ?? sha256File(sourcePath);
  const targetDir = path.join(options.storageRoot, 'bin', options.version, options.target, verifiedHash);
  const destination = path.join(targetDir, path.basename(sourcePath));
  let destinationValid = validBootstrappedCopy(destination, verifiedHash, platform);
  if (!destinationValid) {
    fs.mkdirSync(targetDir, { recursive: true, mode: 0o700 });
    const temp = path.join(
      targetDir,
      `.${path.basename(sourcePath)}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`,
    );
    try {
      fs.copyFileSync(sourcePath, temp);
      fs.chmodSync(temp, 0o755);
      if (sha256File(temp) !== verifiedHash) {
        throw new Error('bootstrapped gohtml-lsp executable failed hash validation');
      }
      try {
        fs.renameSync(temp, destination);
      } catch {
        // Another process or a stale/corrupt destination may require retrying.
        if (validBootstrappedCopy(destination, verifiedHash, platform)) {
          fs.rmSync(temp, { force: true });
        } else {
          fs.rmSync(destination, { force: true });
          fs.renameSync(temp, destination);
        }
      }
      destinationValid = validBootstrappedCopy(destination, verifiedHash, platform);
      if (!destinationValid) {
        throw new Error('bootstrapped gohtml-lsp executable is missing or not executable after installation');
      }
    } finally {
      fs.rmSync(temp, { force: true });
    }
  }
  pruneStaleBootstrapsInternal({
    storageRoot: options.storageRoot,
    version: options.version,
    target: options.target,
    currentHash: verifiedHash,
    now: options.now,
    log: options.log,
  });
  return destination;
}
