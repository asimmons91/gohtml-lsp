#!/usr/bin/env node
import { parseCliArgs } from './config';
import { runServer } from './server/main';

const argv = process.argv.slice(2);
const cli = parseCliArgs(argv);

if (cli.version) {
  console.log('gohtml-lsp 0.1.0');
  process.exit(0);
}
if (cli.help) {
  console.log(`gohtml-lsp — Go html/template language server (Phase 1 developer preview)

Usage: gohtml-lsp [--stdio] [--config <path>]

Options:
  --stdio            Communicate over stdin/stdout (default; used by editors)
  --config, -c PATH  Read project settings from PATH instead of <root>/.gohtml-lsp.json
  --version, -v      Print the server version
  --help, -h         Show this help

Environment:
  GOHTML_HELPER_BIN  Path to the native gohtml-go-helper binary
`);
  process.exit(0);
}

runServer({ argv, configPath: cli.configPath }).catch((error) => {
  console.error(`[gohtml-lsp] fatal: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  process.exit(1);
});
