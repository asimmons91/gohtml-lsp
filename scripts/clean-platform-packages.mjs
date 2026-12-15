#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
for (const name of fs.readdirSync(path.join(root, 'packages'))) {
  if (!name.startsWith('platform-')) continue;
  fs.rmSync(path.join(root, 'packages', name, 'bin'), { recursive: true, force: true });
}
