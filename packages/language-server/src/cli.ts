#!/usr/bin/env node
import fs from 'node:fs';
import { parseCliArgs } from './config';
import { resolveHelperBin } from './paths';
import {
  extractEmbeddedPlugin,
  isPackagedSea,
  readPackagedManifest,
  resolveEmbeddedHelper,
} from './runtime';
import { runServer } from './server/main';

function packageVersion(): string {
  const packaged = readPackagedManifest();
  if (packaged?.version) return packaged.version;
  for (const relative of ['../package.json', './package.json']) {
    try {
      const manifest = JSON.parse(fs.readFileSync(new URL(relative, import.meta.url), 'utf8')) as { version?: string };
      if (manifest.version) return manifest.version;
    } catch {
      // try next location
    }
  }
  return 'unknown';
}

const argv = process.argv.slice(2);
const cli = parseCliArgs(argv);

if (cli.version) {
  console.log(`gohtml-lsp ${packageVersion()}`);
  process.exit(0);
}
if (cli.help) {
  console.log(`gohtml-lsp — Go html/template language server (V1.1)

Usage: gohtml-lsp [--stdio] [--config <path>]

Options:
  --stdio                    Communicate over stdin/stdout (default; used by editors)
  --config, -c PATH          Read project settings from PATH instead of <root>/.gohtml-lsp.json
  --extract-plugin DIR       Extract the embedded Neovim plugin tree and LICENSE to DIR
  --force                    Overwrite differing files when extracting the plugin
  --print-helper-path        Extract/print the embedded Go helper binary path
  --print-manifest           Print embedded runtime/helper manifest JSON
  --version, -v              Print the server version
  --help, -h                 Show this help

Environment:
  GOHTML_HELPER_BIN          Path to the native gohtml-go-helper binary override
  GOHTML_CACHE_DIR           Override the embedded helper extraction cache root
`);
  process.exit(0);
}
if (cli.printManifest) {
  const manifest = readPackagedManifest() ?? {
    version: packageVersion(),
    target: `${process.platform}-${process.arch}`,
    packaged: false,
  };
  console.log(JSON.stringify(manifest));
  process.exit(0);
}
if (cli.printHelperPath) {
  if (isPackagedSea()) {
    const embedded = resolveEmbeddedHelper();
    if (!embedded || embedded.error) {
      console.error(`gohtml-lsp: failed to extract embedded helper: ${embedded?.error ?? 'embedded helper unavailable'}`);
      process.exit(1);
    }
    console.log(embedded.path);
    process.exit(0);
  }
  console.log(resolveHelperBin(undefined, process.cwd()));
  process.exit(0);
}
if (cli.extractPlugin !== undefined) {
  if (!cli.extractPlugin) {
    console.error('gohtml-lsp: --extract-plugin requires a target directory');
    process.exit(1);
  }
  try {
    const result = extractEmbeddedPlugin(cli.extractPlugin, cli.force);
    console.log(
      `Extracted Neovim plugin to ${cli.extractPlugin} (${result.extracted.length} written, ${result.unchanged.length} unchanged)`,
    );
    process.exit(0);
  } catch (error) {
    console.error(`gohtml-lsp: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

runServer({ argv, configPath: cli.configPath }).catch((error) => {
  console.error(`[gohtml-lsp] fatal: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  process.exit(1);
});
