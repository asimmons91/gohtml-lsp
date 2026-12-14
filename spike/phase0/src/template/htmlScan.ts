export interface HtmlAttr {
  name: string;
  nameStart: number;
  nameEnd: number;
  valueStart?: number;
  valueEnd?: number;
  quote?: '"' | "'" | '';
  tagName: string;
}

export interface HtmlRawBlock {
  tag: 'style' | 'script';
  attrs: HtmlAttr[];
  start: number;
  startTagEnd: number;
  contentStart: number;
  contentEnd: number;
  end: number;
}

export interface HtmlTag {
  name: string;
  rawName: string;
  start: number;
  end: number;
  attrs: HtmlAttr[];
  selfClosing: boolean;
  rawBlock?: HtmlRawBlock;
}

export interface HtmlComment {
  start: number;
  end: number;
}

export interface HtmlScanResult {
  tags: HtmlTag[];
  rawBlocks: HtmlRawBlock[];
  comments: HtmlComment[];
  attrs: HtmlAttr[];
}

function isWs(c: string | undefined): boolean {
  return c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === '\f';
}

function isNameChar(c: string | undefined): boolean {
  if (c === undefined) return false;
  return /[A-Za-z0-9:_-]/.test(c);
}

function isAsciiLetter(c: string | undefined): boolean {
  return c !== undefined && /[A-Za-z]/.test(c);
}

function asciiLower(value: string): string {
  return value.replace(/[A-Z]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 32));
}

/**
 * Small HTML tag/attribute/raw-text scanner. It runs on an action-masked HTML
 * string of the same length as the host document, so all offsets equal host
 * offsets. It is intentionally not a full HTML tree builder.
 */
export function scanHtml(masked: string): HtmlScanResult {
  const result: HtmlScanResult = { tags: [], rawBlocks: [], comments: [], attrs: [] };
  const lower = asciiLower(masked);
  let i = 0;
  while (i < masked.length) {
    if (masked.startsWith('<!--', i)) {
      const close = masked.indexOf('-->', i + 4);
      const end = close >= 0 ? close + 3 : masked.length;
      result.comments.push({ start: i, end });
      i = end;
      continue;
    }
    if (masked[i] !== '<') {
      i++;
      continue;
    }
    // Closing tag, declaration, or processing instruction.
    if (masked[i + 1] === '/' || masked[i + 1] === '!' || masked[i + 1] === '?') {
      const close = masked.indexOf('>', i + 2);
      i = close >= 0 ? close + 1 : masked.length;
      continue;
    }
    if (!isAsciiLetter(masked[i + 1])) {
      i++;
      continue;
    }

    const tagStart = i;
    let j = i + 1;
    const nameStart = j;
    while (j < masked.length && isNameChar(masked[j])) j++;
    const rawName = masked.slice(nameStart, j);
    const name = asciiLower(rawName);
    const attrs: HtmlAttr[] = [];
    let selfClosing = false;
    let tagEnd = masked.length;

    while (j < masked.length) {
      while (j < masked.length && isWs(masked[j])) j++;
      if (j >= masked.length) {
        tagEnd = masked.length;
        break;
      }
      if (masked[j] === '>') {
        tagEnd = j + 1;
        j++;
        break;
      }
      if (masked[j] === '/' && masked[j + 1] === '>') {
        selfClosing = true;
        tagEnd = j + 2;
        j += 2;
        break;
      }
      if (masked[j] === '/') {
        j++;
        continue;
      }
      // Attribute name.
      const attrNameStart = j;
      while (j < masked.length && !isWs(masked[j]) && masked[j] !== '=' && masked[j] !== '>' && masked[j] !== '/') {
        j++;
      }
      const attrNameEnd = j;
      if (attrNameEnd === attrNameStart) {
        j++;
        continue;
      }
      const attrName = asciiLower(masked.slice(attrNameStart, attrNameEnd));
      while (j < masked.length && isWs(masked[j])) j++;
      let valueStart: number | undefined;
      let valueEnd: number | undefined;
      let quote: '"' | "'" | '' | undefined;
      if (masked[j] === '=') {
        j++;
        while (j < masked.length && isWs(masked[j])) j++;
        if (masked[j] === '"' || masked[j] === "'") {
          quote = masked[j] as '"' | "'";
          j++;
          valueStart = j;
          while (j < masked.length && masked[j] !== quote) j++;
          valueEnd = j;
          if (j < masked.length) j++;
        } else if (masked[j] !== '>' && masked[j] !== undefined) {
          quote = '';
          valueStart = j;
          while (j < masked.length && !isWs(masked[j]) && masked[j] !== '>') j++;
          valueEnd = j;
        }
      }
      const attr: HtmlAttr = {
        name: attrName,
        nameStart: attrNameStart,
        nameEnd: attrNameEnd,
        tagName: name,
      };
      if (valueStart !== undefined && valueEnd !== undefined) {
        attr.valueStart = valueStart;
        attr.valueEnd = valueEnd;
        attr.quote = quote;
      }
      attrs.push(attr);
      result.attrs.push(attr);
    }

    const tag: HtmlTag = {
      name,
      rawName,
      start: tagStart,
      end: tagEnd,
      attrs,
      selfClosing,
    };
    result.tags.push(tag);

    if (!selfClosing && (name === 'script' || name === 'style')) {
      const contentStart = tagEnd;
      let search = contentStart;
      let closeStart = -1;
      const closePrefix = `</${name}`;
      while (search < lower.length) {
        const idx = lower.indexOf(closePrefix, search);
        if (idx < 0) break;
        const after = lower[idx + closePrefix.length];
        if (after === undefined || after === '>' || isWs(after) || after === '/') {
          closeStart = idx;
          break;
        }
        search = idx + closePrefix.length;
      }
      const contentEnd = closeStart >= 0 ? closeStart : masked.length;
      let rawEnd = masked.length;
      if (closeStart >= 0) {
        const gt = masked.indexOf('>', closeStart + closePrefix.length);
        rawEnd = gt >= 0 ? gt + 1 : masked.length;
      }
      const rawBlock: HtmlRawBlock = {
        tag: name,
        attrs,
        start: tagStart,
        startTagEnd: tagEnd,
        contentStart,
        contentEnd,
        end: rawEnd,
      };
      tag.rawBlock = rawBlock;
      result.rawBlocks.push(rawBlock);
      i = rawEnd;
      continue;
    }
    i = tagEnd > tagStart ? tagEnd : tagStart + 1;
  }
  return result;
}

/** Return the attribute value (unquoted) if it exists. */
export function attrValue(masked: string, attr: HtmlAttr): string | undefined {
  if (attr.valueStart === undefined || attr.valueEnd === undefined) return undefined;
  return masked.slice(attr.valueStart, attr.valueEnd);
}
