export type ActionKind = 'comment' | 'block' | 'expression' | 'empty';

export interface TemplateAction {
  start: number;
  end: number;
  contentStart: number;
  contentEnd: number;
  raw: string;
  kind: ActionKind;
  keyword: string;
  terminated: boolean;
}

const BLOCK_KEYWORDS = new Set([
  'if', 'else', 'end', 'range', 'with', 'define', 'template', 'block', 'break', 'continue',
]);

function isSpace(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n';
}

function classify(trimmed: string): { kind: ActionKind; keyword: string } {
  if (trimmed === '') return { kind: 'empty', keyword: '' };
  if (trimmed.startsWith('/*')) return { kind: 'comment', keyword: '' };
  let name = trimmed;
  const ws = name.search(/[ \t\r\n]/);
  if (ws >= 0) name = name.slice(0, ws);
  if (BLOCK_KEYWORDS.has(name)) return { kind: 'block', keyword: name };
  return { kind: 'expression', keyword: '' };
}

/** Remove surrounding whitespace and Go template trim markers from an action body. */
export function trimmedContent(text: string, start: number, end: number): { start: number; end: number; text: string } {
  while (start < end && isSpace(text[start])) start++;
  while (end > start && isSpace(text[end - 1])) end--;
  if (start < end && text[start] === '-' && start + 1 < end && isSpace(text[start + 1])) {
    start++;
    while (start < end && isSpace(text[start])) start++;
  }
  if (end > start && text[end - 1] === '-') {
    let k = end - 1;
    while (k > start && isSpace(text[k - 1])) k--;
    if (k < end - 1) {
      end = k;
      while (end > start && isSpace(text[end - 1])) end--;
    }
  }
  return { start, end, text: text.slice(start, end) };
}

function makeAction(
  text: string,
  start: number,
  end: number,
  contentStart: number,
  contentEnd: number,
  terminated: boolean,
): TemplateAction {
  const trimmed = trimmedContent(text, contentStart, contentEnd).text;
  const { kind, keyword } = classify(trimmed);
  return {
    start,
    end,
    contentStart,
    contentEnd,
    raw: text.slice(start, end),
    kind,
    keyword,
    terminated,
  };
}

/**
 * Tolerant Go template action scanner. It finds {{ ... }} spans while respecting
 * quoted strings, raw strings, rune literals, comments, trim markers, and
 * incomplete actions at EOF. It uses UTF-16 string indices, matching LSP and Volar.
 */
export interface TemplateDelimiters {
  left: string;
  right: string;
}

const DEFAULT_DELIMITERS: TemplateDelimiters = { left: '{{', right: '}}' };

export function scanTemplateActions(text: string, delimiters?: Partial<TemplateDelimiters>): TemplateAction[] {
  const left = delimiters?.left || DEFAULT_DELIMITERS.left;
  const right = delimiters?.right || DEFAULT_DELIMITERS.right;
  const out: TemplateAction[] = [];
  let i = 0;
  while (i + left.length <= text.length) {
    if (!text.startsWith(left, i)) {
      i++;
      continue;
    }
    const start = i;
    let j = i + left.length;
    if (j + 1 < text.length && text[j] === '-' && isSpace(text[j + 1])) j++;

    // Comment action: find */ first, then the next }}.
    let k = j;
    while (k < text.length && isSpace(text[k])) k++;
    if (k + 1 < text.length && text[k] === '/' && text[k + 1] === '*') {
      const closeComment = text.indexOf('*/', k + 2);
      if (closeComment < 0) {
        out.push(makeAction(text, start, text.length, j, text.length, false));
        break;
      }
      const afterComment = closeComment + 2;
      const closeAction = text.indexOf(right, afterComment);
      if (closeAction < 0) {
        out.push(makeAction(text, start, text.length, j, text.length, false));
        break;
      }
      const contentEnd = closeAction;
      const end = contentEnd + right.length;
      out.push(makeAction(text, start, end, j, contentEnd, true));
      i = end;
      continue;
    }

    let quote: string | null = null;
    let endPos = -1;
    let contentEnd = text.length;
    for (let p = j; p < text.length; p++) {
      const c = text[p];
      if (quote !== null) {
        if (quote === '`') {
          if (c === '`') quote = null;
          continue;
        }
        if (c === '\\') {
          p++;
          continue;
        }
        if (c === quote) quote = null;
        continue;
      }
      if (c === '"' || c === "'" || c === '`') {
        quote = c;
      } else if (text.startsWith(right, p)) {
        endPos = p + right.length;
        contentEnd = p;
        break;
      }
    }
    const terminated = endPos >= 0;
    if (!terminated) endPos = text.length;
    out.push(makeAction(text, start, endPos, j, contentEnd, terminated));
    i = endPos > start ? endPos : start + 2;
  }
  return out;
}

/** True when offset is inside an action (including right before the closing delimiter). */
export function findActionAt(actions: TemplateAction[], offset: number): TemplateAction | undefined {
  for (const action of actions) {
    if (offset > action.start && offset <= action.contentEnd) return action;
  }
  return undefined;
}

export function isInsideAction(actions: TemplateAction[], offset: number): boolean {
  return findActionAt(actions, offset) !== undefined;
}
