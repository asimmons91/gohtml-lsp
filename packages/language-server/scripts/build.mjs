import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outfile = path.join(packageRoot, 'dist', 'cli.js');

await build({
  entryPoints: [path.join(packageRoot, 'src', 'cli.ts')],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node26',
  sourcemap: false,
  legalComments: 'none',
  external: [
    '@volar/*',
    'volar-service-*',
    'typescript',
    'typescript-auto-import-cache',
    'vscode-*',
    'prettier',
  ],
  banner: {
    js: "import { createRequire as __gohtmlCreateRequire } from 'node:module'; const require = __gohtmlCreateRequire(import.meta.url);",
  },
});

fs.chmodSync(outfile, 0o755);
console.log(`built ${path.relative(packageRoot, outfile)}`);
