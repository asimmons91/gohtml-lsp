import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Root of the throwaway Phase 0 spike (spike/phase0). */
export const SPIKE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const FIXTURE_DIR = path.join(SPIKE_ROOT, 'fixtures', 'seam');
export const SERVER_ENTRY = path.join(SPIKE_ROOT, 'src', 'server', 'main.ts');
export const DEFAULT_HELPER_BIN =
  process.env.GOHTML_HELPER_BIN ?? path.join(SPIKE_ROOT, 'gohelper', 'bin', 'gohtml-go-helper');
export const TYPESCRIPT_LIB_DIR = path.join(SPIKE_ROOT, 'node_modules', 'typescript', 'lib');
