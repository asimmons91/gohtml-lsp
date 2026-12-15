import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import type { GohtmlConfig } from '../config';
import { attrValue } from '../template/htmlScan';
import { analyzeTemplate } from '../template/virtualCode';
import type { TemplateDelimiters } from '../template/scanner';

interface PrettierLike {
  format(source: string, options: Record<string, unknown>): Promise<string> | string;
}

async function loadPrettier(projectRoot: string): Promise<PrettierLike | undefined> {
  try {
    const require = createRequire(path.join(projectRoot, 'package.json'));
    const resolved = require.resolve('prettier');
    const mod = await import(pathToFileURL(resolved).href);
    const prettier = (mod.default ?? mod) as PrettierLike;
    if (typeof prettier.format !== 'function') return undefined;
    return prettier;
  } catch {
    return undefined;
  }
}

/**
 * Optionally format embedded CSS/JS blocks with the project's Prettier.
 * Blocks containing template actions are left untouched; if Prettier is
 * unavailable or fails, the input is returned unchanged.
 */
export async function formatEmbeddedWithPrettier(
  text: string,
  config: GohtmlConfig,
  projectRoot: string,
  log: (message: string) => void = (message) => console.error(message),
  delimiters?: Partial<TemplateDelimiters>,
): Promise<string> {
  if (!config.format.prettier) return text;
  const prettier = await loadPrettier(projectRoot);
  if (!prettier) {
    log('[gohtml-lsp] format.prettier is enabled but Prettier is not available in the project; skipping Prettier');
    return text;
  }
  const analysis = analyzeTemplate(text, delimiters);
  const blocks = [...analysis.rawBlocks].sort((a, b) => b.contentStart - a.contentStart);
  let out = text;
  for (const block of blocks) {
    if (block.tag !== 'style' && block.tag !== 'script') continue;
    if (analysis.actions.some((action) => action.end > block.contentStart && action.start < block.contentEnd)) {
      // Formatting around template actions would move placeholder text; skip this block.
      continue;
    }
    const content = text.slice(block.contentStart, block.contentEnd);
    if (!content.trim()) continue;
    let parser = 'babel';
    if (block.tag === 'style') {
      parser = 'css';
    } else {
      const lang = attrValue(text, block.attrs.find((a) => a.name === 'lang') ?? ({} as any));
      const type = attrValue(text, block.attrs.find((a) => a.name === 'type') ?? ({} as any));
      if (lang === 'ts' || type === 'text/typescript' || type === 'application/typescript') parser = 'typescript';
    }
    try {
      const formatted = String(
        await prettier.format(content, {
          parser,
          tabWidth: config.format.tabWidth,
          useTabs: config.format.useTabs,
          endOfLine: 'auto',
        }),
      );
      out = out.slice(0, block.contentStart) + formatted + out.slice(block.contentEnd);
    } catch (error) {
      log(`[gohtml-lsp] Prettier failed on ${block.tag} block; leaving it unchanged: ${String(error)}`);
    }
  }
  return out;
}
