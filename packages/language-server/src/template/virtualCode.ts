import type { CodeInformation, CodeMapping, IScriptSnapshot, VirtualCode } from '@volar/language-core';
import { scanTemplateActions, type TemplateAction, type TemplateDelimiters } from './scanner';
import { scanHtml, type HtmlAttr, type HtmlRawBlock } from './htmlScan';

export const ALL_ENABLED: CodeInformation = {
  completion: true,
  format: true,
  navigation: true,
  semantic: true,
  structure: true,
  verification: true,
};

/** Embedded documents are formatted by the root template formatter, never directly. */
export const EMBEDDED_ENABLED: CodeInformation = {
  ...ALL_ENABLED,
  format: false,
};

export const DISABLED: CodeInformation = {
  completion: false,
  format: false,
  navigation: false,
  semantic: false,
  structure: false,
  verification: false,
};

export interface VirtualDocumentSpec {
  id: string;
  languageId: string;
  text: string;
  mappings: CodeMapping[];
}

export interface TemplateAnalysis {
  actions: TemplateAction[];
  html: VirtualDocumentSpec;
  styles: VirtualDocumentSpec[];
  scripts: VirtualDocumentSpec[];
  handlers: VirtualDocumentSpec[];
  rawBlocks: HtmlRawBlock[];
  attrs: HtmlAttr[];
  finalHtmlMask: string;
}

export function createSnapshot(text: string): IScriptSnapshot {
  return {
    getText: (start: number, end: number) => text.slice(start, end),
    getLength: () => text.length,
    getChangeRange: () => undefined,
  };
}

function makeMapping(
  sourceOffset: number,
  generatedOffset: number,
  sourceLength: number,
  generatedLength: number,
  data: CodeInformation,
): CodeMapping {
  return {
    sourceOffsets: [sourceOffset],
    generatedOffsets: [generatedOffset],
    lengths: [sourceLength],
    generatedLengths: [generatedLength],
    data,
  };
}

function replacePreservingNewlines(segment: string, filler: string): string {
  let out = '';
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    out += ch === '\n' || ch === '\r' ? ch : filler;
  }
  return out;
}

function genericMask(text: string, actions: TemplateAction[]): string {
  let out = '';
  let cursor = 0;
  for (const action of actions) {
    out += text.slice(cursor, action.start);
    out += replacePreservingNewlines(text.slice(action.start, action.end), 'x');
    cursor = action.end;
  }
  out += text.slice(cursor);
  return out;
}

type ActionContext =
  | { type: 'text' }
  | { type: 'comment' }
  | { type: 'tag' }
  | { type: 'raw'; block: HtmlRawBlock }
  | { type: 'attr-value'; attr: HtmlAttr };

function contextForAction(action: TemplateAction, prelim: ReturnType<typeof scanHtml>): ActionContext {
  for (const block of prelim.rawBlocks) {
    if (action.start >= block.contentStart && action.start < block.contentEnd) {
      return { type: 'raw', block };
    }
  }
  for (const attr of prelim.attrs) {
    if (attr.valueStart === undefined || attr.valueEnd === undefined) continue;
    if (action.start >= attr.valueStart && action.start <= attr.valueEnd) {
      return { type: 'attr-value', attr };
    }
  }
  for (const comment of prelim.comments) {
    if (action.start >= comment.start && action.start < comment.end) return { type: 'comment' };
  }
  for (const tag of prelim.tags) {
    if (action.start >= tag.start && action.start < tag.end) return { type: 'tag' };
  }
  return { type: 'text' };
}

type Piece =
  | { kind: 'copy'; start: number; end: number }
  | { kind: 'action'; start: number; end: number; action: TemplateAction };

function splitRange(regionStart: number, regionEnd: number, actions: TemplateAction[]): Piece[] {
  const pieces: Piece[] = [];
  let cursor = regionStart;
  for (const action of actions) {
    if (action.end <= regionStart || action.start >= regionEnd) continue;
    const aStart = Math.max(action.start, regionStart);
    const aEnd = Math.min(action.end, regionEnd);
    if (aStart > cursor) pieces.push({ kind: 'copy', start: cursor, end: aStart });
    if (aEnd > aStart) pieces.push({ kind: 'action', start: aStart, end: aEnd, action });
    if (aEnd > cursor) cursor = aEnd;
  }
  if (cursor < regionEnd) pieces.push({ kind: 'copy', start: cursor, end: regionEnd });
  return pieces;
}

function buildCssDocument(
  text: string,
  regionStart: number,
  regionEnd: number,
  actions: TemplateAction[],
  id: string,
  prefix = '',
  suffix = '',
): VirtualDocumentSpec {
  const pieces = splitRange(regionStart, regionEnd, actions);
  let generated = prefix;
  const mappings: CodeMapping[] = [];
  for (const piece of pieces) {
    const genStart = generated.length;
    if (piece.kind === 'copy') {
      const chunk = text.slice(piece.start, piece.end);
      generated += chunk;
      if (chunk.length > 0) {
        mappings.push(makeMapping(piece.start, genStart, chunk.length, chunk.length, EMBEDDED_ENABLED));
      }
    } else {
      const placeholder = 'red';
      generated += placeholder;
      mappings.push(makeMapping(piece.start, genStart, piece.end - piece.start, placeholder.length, DISABLED));
    }
  }
  generated += suffix;
  return { id, languageId: 'css', text: generated, mappings };
}

type JsState =
  | { kind: 'code' }
  | { kind: 'single' }
  | { kind: 'double' }
  | { kind: 'template' }
  | { kind: 'line-comment' }
  | { kind: 'block-comment' };

function advanceJsState(initial: JsState, chunk: string): JsState {
  let state = initial;
  let i = 0;
  while (i < chunk.length) {
    const c = chunk[i];
    switch (state.kind) {
      case 'code':
        if (c === "'") state = { kind: 'single' };
        else if (c === '"') state = { kind: 'double' };
        else if (c === '`') state = { kind: 'template' };
        else if (c === '/' && chunk[i + 1] === '/') {
          state = { kind: 'line-comment' };
          i++;
        } else if (c === '/' && chunk[i + 1] === '*') {
          state = { kind: 'block-comment' };
          i++;
        }
        i++;
        break;
      case 'single':
      case 'double':
      case 'template': {
        const quote = state.kind === 'single' ? "'" : state.kind === 'double' ? '"' : '`';
        if (c === '\\') {
          i += 2;
          continue;
        }
        if (c === quote) state = { kind: 'code' };
        i++;
        break;
      }
      case 'line-comment':
        if (c === '\n' || c === '\r') state = { kind: 'code' };
        i++;
        break;
      case 'block-comment':
        if (c === '*' && chunk[i + 1] === '/') {
          state = { kind: 'code' };
          i += 2;
        } else {
          i++;
        }
        break;
    }
  }
  return state;
}

function buildJsDocument(
  text: string,
  regionStart: number,
  regionEnd: number,
  actions: TemplateAction[],
  id: string,
  languageId: 'typescript' | 'javascript',
  prefix = '',
  suffix = '',
): VirtualDocumentSpec {
  const pieces = splitRange(regionStart, regionEnd, actions);
  let generated = prefix;
  const mappings: CodeMapping[] = [];
  let state: JsState = { kind: 'code' };
  for (const piece of pieces) {
    const genStart = generated.length;
    if (piece.kind === 'copy') {
      const chunk = text.slice(piece.start, piece.end);
      generated += chunk;
      if (chunk.length > 0) {
        mappings.push(makeMapping(piece.start, genStart, chunk.length, chunk.length, EMBEDDED_ENABLED));
      }
      state = advanceJsState(state, chunk);
    } else {
      const placeholder = state.kind === 'code'
        ? (languageId === 'typescript' ? '(null as any)' : '/** @type {any} */ (null)')
        : 'x';
      generated += placeholder;
      mappings.push(makeMapping(piece.start, genStart, piece.end - piece.start, placeholder.length, DISABLED));
      // Placeholders are balanced, type-safe tokens and do not change host JS state.
    }
  }
  generated += suffix;
  return { id, languageId, text: generated, mappings };
}

function attrByValue(attrs: HtmlAttr[], text: string, name: string): string | undefined {
  for (const attr of attrs) {
    if (attr.name !== name) continue;
    if (attr.valueStart === undefined || attr.valueEnd === undefined) return undefined;
    return text.slice(attr.valueStart, attr.valueEnd);
  }
  return undefined;
}

// HTML event handler content attributes are a fixed set. Do not treat other
// attributes beginning with "on" (for example `only`, `once`, or `one`) as JS.
const EVENT_HANDLER_ATTRIBUTES = new Set([
  'onabort',
  'onafterprint',
  'onanimationcancel',
  'onanimationend',
  'onanimationiteration',
  'onanimationstart',
  'onauxclick',
  'onbeforecopy',
  'onbeforecut',
  'onbeforeinput',
  'onbeforematch',
  'onbeforepaste',
  'onbeforeprint',
  'onbeforetoggle',
  'onbeforeunload',
  'onblur',
  'oncancel',
  'oncanplay',
  'oncanplaythrough',
  'onchange',
  'onclick',
  'onclose',
  'oncommand',
  'oncontextlost',
  'oncontextmenu',
  'oncontextrestored',
  'oncopy',
  'oncuechange',
  'oncut',
  'ondblclick',
  'ondrag',
  'ondragend',
  'ondragenter',
  'ondragleave',
  'ondragover',
  'ondragstart',
  'ondrop',
  'ondurationchange',
  'onemptied',
  'onencrypted',
  'onended',
  'onenterpictureinpicture',
  'onerror',
  'onfocus',
  'onfocusin',
  'onfocusout',
  'onformdata',
  'onfullscreenchange',
  'onfullscreenerror',
  'ongotpointercapture',
  'onhashchange',
  'oninput',
  'oninvalid',
  'onkeydown',
  'onkeypress',
  'onkeyup',
  'onlanguagechange',
  'onleavepictureinpicture',
  'onload',
  'onloadeddata',
  'onloadedmetadata',
  'onloadstart',
  'onlostpointercapture',
  'onmessage',
  'onmessageerror',
  'onmousedown',
  'onmouseenter',
  'onmouseleave',
  'onmousemove',
  'onmouseout',
  'onmouseover',
  'onmouseup',
  'onoffline',
  'ononline',
  'onpagehide',
  'onpagereveal',
  'onpageshow',
  'onpageswap',
  'onpaste',
  'onpause',
  'onplay',
  'onplaying',
  'onpointercancel',
  'onpointerdown',
  'onpointerenter',
  'onpointerleave',
  'onpointermove',
  'onpointerout',
  'onpointerover',
  'onpointerup',
  'onpopstate',
  'onprogress',
  'onratechange',
  'onreadystatechange',
  'onrejectionhandled',
  'onreset',
  'onresize',
  'onscroll',
  'onscrollend',
  'onsearch',
  'onsecuritypolicyviolation',
  'onseeked',
  'onseeking',
  'onselect',
  'onselectionchange',
  'onselectstart',
  'onslotchange',
  'onstalled',
  'onstorage',
  'onsubmit',
  'onsuspend',
  'ontimeupdate',
  'ontoggle',
  'ontouchcancel',
  'ontouchend',
  'ontouchmove',
  'ontouchstart',
  'ontransitioncancel',
  'ontransitionend',
  'ontransitionrun',
  'ontransitionstart',
  'onunhandledrejection',
  'onunload',
  'onvisibilitychange',
  'onvolumechange',
  'onwaiting',
  'onwaitingforkey',
  'onwebkitanimationend',
  'onwebkitanimationiteration',
  'onwebkitanimationstart',
  'onwebkittransitionend',
  'onwheel',
]);

/** Analyze a host template and produce all Phase 1 virtual documents and mappings. */
export function analyzeTemplate(text: string, delimiters?: Partial<TemplateDelimiters>): TemplateAnalysis {
  const actions = scanTemplateActions(text, delimiters);
  const prelim = scanHtml(genericMask(text, actions));

  // Build the final context-aware, same-length HTML mask.
  let finalHtmlMask = '';
  let cursor = 0;
  for (const action of actions) {
    finalHtmlMask += text.slice(cursor, action.start);
    const ctx = contextForAction(action, prelim);
    const filler = ctx.type === 'attr-value' || ctx.type === 'tag' ? 'x' : ' ';
    finalHtmlMask += replacePreservingNewlines(text.slice(action.start, action.end), filler);
    cursor = action.end;
  }
  finalHtmlMask += text.slice(cursor);

  // HTML virtual doc: copied regions outside actions map 1:1; actions are unmapped.
  const htmlMappings: CodeMapping[] = [];
  cursor = 0;
  for (const action of actions) {
    if (action.start > cursor) {
      htmlMappings.push(makeMapping(cursor, cursor, action.start - cursor, action.start - cursor, EMBEDDED_ENABLED));
    }
    cursor = Math.max(cursor, action.end);
  }
  if (cursor < text.length) {
    htmlMappings.push(makeMapping(cursor, cursor, text.length - cursor, text.length - cursor, EMBEDDED_ENABLED));
  }
  const html: VirtualDocumentSpec = {
    id: 'html',
    languageId: 'html',
    text: finalHtmlMask,
    mappings: htmlMappings,
  };

  const styles: VirtualDocumentSpec[] = [];
  const scripts: VirtualDocumentSpec[] = [];
  const handlers: VirtualDocumentSpec[] = [];

  let styleCount = 0;
  let scriptCount = 0;
  let handlerCount = 0;
  const STYLE_ATTR_PREFIX = '.gohtml-style { ';
  const STYLE_ATTR_SUFFIX = ' }';
  const HANDLER_PREFIX = 'function __gohtml_handler(this: any, event: any) {\n';
  const HANDLER_SUFFIX = '\n}';

  for (const block of prelim.rawBlocks) {
    if (block.tag === 'style') {
      if (block.contentEnd > block.contentStart) {
        styles.push(buildCssDocument(text, block.contentStart, block.contentEnd, actions, `style_${styleCount++}`));
      }
    } else {
      if (block.contentEnd > block.contentStart) {
        const lang = attrByValue(block.attrs, text, 'lang');
        const type = attrByValue(block.attrs, text, 'type');
        const languageId = lang === 'ts' || type === 'text/typescript' || type === 'application/typescript'
          ? 'typescript'
          : 'javascript';
        scripts.push(buildJsDocument(text, block.contentStart, block.contentEnd, actions, `script_${scriptCount++}`, languageId));
      }
    }
  }

  for (const attr of prelim.attrs) {
    if (attr.valueStart === undefined || attr.valueEnd === undefined) continue;
    if (attr.valueStart >= attr.valueEnd) continue;
    if (attr.name === 'style') {
      styles.push(
        buildCssDocument(
          text,
          attr.valueStart,
          attr.valueEnd,
          actions,
          `style_attr_${styleCount++}`,
          STYLE_ATTR_PREFIX,
          STYLE_ATTR_SUFFIX,
        ),
      );
    } else if (EVENT_HANDLER_ATTRIBUTES.has(attr.name)) {
      handlers.push(
        buildJsDocument(
          text,
          attr.valueStart,
          attr.valueEnd,
          actions,
          `handler_${handlerCount++}`,
          'typescript',
          HANDLER_PREFIX,
          HANDLER_SUFFIX,
        ),
      );
    }
  }

  return {
    actions,
    html,
    styles,
    scripts,
    handlers,
    rawBlocks: prelim.rawBlocks,
    attrs: prelim.attrs,
    finalHtmlMask,
  };
}

export class EmbeddedVirtualCode implements VirtualCode {
  readonly embeddedCodes: VirtualCode[] = [];
  constructor(
    public readonly id: string,
    public readonly languageId: string,
    public readonly snapshot: IScriptSnapshot,
    public readonly mappings: CodeMapping[],
  ) {}
}

export class GotmplVirtualCode implements VirtualCode {
  readonly id = 'root';
  readonly languageId = 'gotmpl';
  snapshot: IScriptSnapshot;
  mappings: CodeMapping[] = [];
  embeddedCodes: VirtualCode[] = [];
  analysis: TemplateAnalysis;

  delimiters: Partial<TemplateDelimiters> | undefined;

  constructor(snapshot: IScriptSnapshot, delimiters?: Partial<TemplateDelimiters>) {
    this.snapshot = snapshot;
    this.delimiters = delimiters;
    this.analysis = analyzeTemplate(snapshot.getText(0, snapshot.getLength()), delimiters);
    this.rebuild(this.analysis);
  }

  update(snapshot: IScriptSnapshot, delimiters?: Partial<TemplateDelimiters>): void {
    this.snapshot = snapshot;
    if (delimiters) this.delimiters = delimiters;
    this.analysis = analyzeTemplate(snapshot.getText(0, snapshot.getLength()), this.delimiters);
    this.rebuild(this.analysis);
  }

  private rebuild(analysis: TemplateAnalysis): void {
    const length = this.snapshot.getLength();
    this.mappings = [makeMapping(0, 0, length, length, ALL_ENABLED)];
    const specs: VirtualDocumentSpec[] = [
      analysis.html,
      ...analysis.styles,
      ...analysis.scripts,
      ...analysis.handlers,
    ];
    this.embeddedCodes = specs.map(
      (spec) => new EmbeddedVirtualCode(spec.id, spec.languageId, createSnapshot(spec.text), spec.mappings),
    );
  }
}
