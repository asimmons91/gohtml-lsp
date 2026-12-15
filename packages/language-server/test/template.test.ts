import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { SourceMap, forEachEmbeddedCode, isCompletionEnabled } from '@volar/language-core';
import { findActionAt, scanTemplateActions, trimmedContent } from '../src/template/scanner';
import { scanHtml } from '../src/template/htmlScan';
import {
  EMBEDDED_ENABLED,
  analyzeTemplate,
  createSnapshot,
  GotmplVirtualCode,
  type VirtualDocumentSpec,
} from '../src/template/virtualCode';
import {
  actionsPreserved,
  mapVirtualRangeToHost,
  validateActionContentEdit,
  validateHostEdit,
} from '../src/template/sourceMap';
import { REPO_ROOT } from '../src/paths';

const MICRO = path.join(REPO_ROOT, 'fixtures', 'micro');
const PHASE1 = path.join(REPO_ROOT, 'fixtures', 'phase1');
const readMicro = (name: string) => fs.readFileSync(path.join(MICRO, name), 'utf8');

test('scanner finds actions and respects strings/comments/trim markers', () => {
  const text = [
    '<h1>{{- .User.Name -}}</h1>',
    '{{if .Active}}on{{else}}off{{end}}',
    '{{range .Items}}{{.Title}}{{end}}',
    '{{/* comment with }} inside */}}',
    '{{printf "%s}}" .User.Name}}',
  ].join('\n');
  const actions = scanTemplateActions(text);
  assert.equal(actions.length, 9);
  assert.deepEqual(
    actions.map((a) => [a.kind, a.keyword, a.raw]),
    [
      ['expression', '', '{{- .User.Name -}}'],
      ['block', 'if', '{{if .Active}}'],
      ['block', 'else', '{{else}}'],
      ['block', 'end', '{{end}}'],
      ['block', 'range', '{{range .Items}}'],
      ['expression', '', '{{.Title}}'],
      ['block', 'end', '{{end}}'],
      ['comment', '', '{{/* comment with }} inside */}}'],
      ['expression', '', '{{printf "%s}}" .User.Name}}'],
    ],
  );
  for (const action of actions) assert.equal(text.slice(action.start, action.end), action.raw);
  const trim = trimmedContent(text, actions[0].contentStart, actions[0].contentEnd);
  assert.equal(trim.text, '.User.Name');
});

test('scanner handles incomplete actions and boundaries', () => {
  const text = '<h1>{{.User.';
  const [a] = scanTemplateActions(text);
  assert.equal(a.terminated, false);
  assert.equal(a.end, text.length);
  assert.ok(findActionAt([a], text.length));
  assert.equal(findActionAt([a], 0), undefined);
  const complete = '<h1>{{.User.Name}}</h1>';
  const [b] = scanTemplateActions(complete);
  assert.equal(findActionAt([b], b.start), undefined);
  assert.ok(findActionAt([b], b.start + 1));
  assert.ok(findActionAt([b], b.contentEnd));
  assert.equal(findActionAt([b], b.end), undefined);
});

test('html scanner finds raw blocks and exact attribute offsets', () => {
  const masked = '<div class="card xxxxx"><style>.a { color: xxx; }</style><button onclick="console.log(xx)">x</button></div>';
  const scan = scanHtml(masked);
  assert.equal(scan.rawBlocks.length, 1);
  const style = scan.rawBlocks[0];
  assert.equal(style.tag, 'style');
  assert.equal(masked.slice(style.contentStart, style.contentEnd), '.a { color: xxx; }');
  const cls = scan.attrs.find((a) => a.name === 'class');
  assert.ok(cls && cls.valueStart !== undefined && cls.valueEnd !== undefined);
  assert.equal(masked.slice(cls.valueStart, cls.valueEnd), 'card xxxxx');
  const onclick = scan.attrs.find((a) => a.name === 'onclick');
  assert.ok(onclick && onclick.valueStart !== undefined && onclick.valueEnd !== undefined);
  assert.equal(masked.slice(onclick.valueStart, onclick.valueEnd), 'console.log(xx)');
});

test('analyzeTemplate masks HTML, extracts CSS/TS/handler docs, and disables placeholders', () => {
  const doc = [
    '<style>.a { color: {{.Color}}; }</style>',
    '<p class="card {{if .Active}}active{{end}}">{{.User.}}</p>',
    '<p style="color: {{.Color}}">styled</p>',
    '<script type="module">import * as web from "@web/roles"; const u = {{.User}}; const s = "{{.Name}}"; console.</script>',
    '<button onclick="console.log({{.User}})">x</button>',
  ].join('\n');
  const analysis = analyzeTemplate(doc);
  assert.equal(analysis.finalHtmlMask.length, doc.length);
  assert.ok(!analysis.finalHtmlMask.includes('{{'));
  assert.equal(analysis.html.text.length, doc.length);
  const classAttrStart = doc.indexOf('card {{if');
  assert.equal(
    analysis.html.text.slice(classAttrStart, classAttrStart + 'card {{if .Active}}'.length),
    'card ' + 'x'.repeat('{{if .Active}}'.length),
  );
  assert.equal(analysis.styles.length, 2);
  assert.equal(analysis.scripts.length, 1);
  assert.equal(analysis.handlers.length, 1);
  assert.equal(analysis.styles[0].text, '.a { color: red; }');
  assert.equal(analysis.styles[1].text, '.gohtml-style { color: red }');
  assert.equal(
    analysis.scripts[0].text,
    'import * as web from "@web/roles"; const u = /** @type {any} */ (null); const s = "x"; console.',
  );
  assert.equal(analysis.scripts[0].languageId, 'javascript');
  assert.equal(
    analysis.handlers[0].text,
    'function __gohtml_handler(this: any, event: any) {\nconsole.log((null as any))\n}',
  );
  assert.equal(analysis.handlers[0].languageId, 'typescript');
  for (const spec of [analysis.html, ...analysis.styles, ...analysis.scripts, ...analysis.handlers]) {
    for (const mapping of spec.mappings) {
      assert.equal(mapping.data.format, false, `${spec.id} embedded formatting must be disabled in Volar mappings`);
    }
  }
});

test('only real HTML event-handler attributes become wrapper documents', () => {
  const doc = [
    '<div only="not js" once="not js" one="not js" on="not js">',
    '<button onclick="return false" onkeydown="console.log(1)">x</button>',
    '</div>',
  ].join('');
  const analysis = analyzeTemplate(doc);
  assert.equal(analysis.handlers.length, 2);
  assert.deepEqual(analysis.handlers.map((h) => h.text), [
    'function __gohtml_handler(this: any, event: any) {\nreturn false\n}',
    'function __gohtml_handler(this: any, event: any) {\nconsole.log(1)\n}',
  ]);
});

test('non-BMP characters inside actions preserve mask length and later embedded ranges', () => {
  const doc = [
    '{{printf "😀" .}}',
    '<style>.a { color: red; }</style>',
    '<script>console.log(1)</script>',
    '<button onclick="console.log(2)">x</button>',
  ].join('\n');
  const analysis = analyzeTemplate(doc);
  assert.equal(analysis.finalHtmlMask.length, doc.length);
  assert.equal(analysis.html.text.length, doc.length);
  assert.equal(analysis.styles[0].text, '.a { color: red; }');
  assert.equal(analysis.scripts[0].text, 'console.log(1)');
  assert.ok(analysis.handlers[0].text.includes('console.log(2)'));
});

test('HTML raw block scanning is length-preserving for Unicode lowercase expansions', () => {
  const doc = [
    '<script>const city = "İ"; console.log(city);</script>',
    '<p class="x">{{.Title}}</p>',
    '<style>/* İ */ .a { color: red; }</style>',
  ].join('\n');
  const analysis = analyzeTemplate(doc);
  assert.equal(analysis.html.text.length, doc.length);
  assert.equal(analysis.scripts[0].text, 'const city = "İ"; console.log(city);');
  assert.ok(analysis.attrs.some((attr) => attr.name === 'class'));
  assert.equal(analysis.styles[0].text, '/* İ */ .a { color: red; }');
});

test('virtual code exposes root/embedded ids and updates cleanly', () => {
  const initial = '<h1>{{.Title}}</h1><style>.a { color: red; }</style><script>console.</script>';
  const code = new GotmplVirtualCode(createSnapshot(initial));
  assert.equal(code.id, 'root');
  assert.equal(code.languageId, 'gotmpl');
  assert.equal(code.mappings[0].data.format, true);
  const embedded = [...forEachEmbeddedCode(code)].filter((c) => c.id !== 'root');
  assert.deepEqual(
    embedded.map((c) => [c.id, c.languageId]),
    [
      ['html', 'html'],
      ['style_0', 'css'],
      ['script_0', 'javascript'],
    ],
  );
  code.update(createSnapshot('<button onclick="console.log(1)">x</button>'));
  const embedded2 = [...forEachEmbeddedCode(code)].filter((c) => c.id !== 'root');
  assert.deepEqual(
    embedded2.map((c) => [c.id, c.languageId]),
    [
      ['html', 'html'],
      ['handler_0', 'typescript'],
    ],
  );
});

test('JS string/comment placeholders and nested branch spans stay valid', () => {
  const doc = [
    '{{if .Active}}{{range .Items}}',
    '<p title="{{.Title}}">{{.Name}}</p>',
    '{{end}}{{else}}<p>none</p>{{end}}',
    '<script>',
    '  const a = "{{.User}}";',
    '  // {{.Comment}}',
    '  const b = `{{.Raw}}`;',
    '</script>',
  ].join('\n');
  const analysis = analyzeTemplate(doc);
  assert.equal(analysis.scripts[0].text, ['', '  const a = "x";', '  // x', '  const b = `x`;', ''].join('\n'));
  assert.equal(analysis.html.text.length, doc.length);
  assert.ok(!analysis.html.text.includes('{{'));
  assert.ok(analysis.html.text.includes('<p>none</p>'));
  assert.equal(analysis.actions.length, 10);
});

function assertRoundTrips(spec: VirtualDocumentSpec, map = new SourceMap(spec.mappings)): void {
  for (const mapping of spec.mappings) {
    if (!isCompletionEnabled(mapping.data)) continue;
    const sourceStart = mapping.sourceOffsets[0];
    const genStart = mapping.generatedOffsets[0];
    const length = mapping.lengths[0];
    const genLength = (mapping.generatedLengths ?? mapping.lengths)[0];
    assert.equal(genLength, length, `${spec.id}: copied mapping lengths must match`);
    for (const delta of [0, Math.floor(length / 2), length - 1]) {
      if (delta < 0 || delta >= length) continue;
      const hostOffset = sourceStart + delta;
      const genOffset = genStart + delta;
      const genLocations = Array.from(map.toGeneratedLocation(hostOffset, isCompletionEnabled));
      assert.ok(genLocations.some(([offset, m]) => m === mapping && offset === genOffset));
      const hostLocations = Array.from(map.toSourceLocation(genOffset, isCompletionEnabled));
      assert.ok(hostLocations.some(([offset, m]) => m === mapping && offset === hostOffset));
      const mapped = mapVirtualRangeToHost(spec.mappings, genOffset, genOffset + 1);
      assert.ok(mapped, `${spec.id}: validator should map copied byte ${genOffset}`);
      assert.equal(mapped.start, hostOffset);
      assert.equal(mapped.end, hostOffset + 1);
    }
  }
}

function checkDoc(name: string) {
  const text = readMicro(name);
  const analysis = analyzeTemplate(text);
  assert.equal(analysis.finalHtmlMask.length, text.length, `${name}: HTML mask length`);
  assert.equal(analysis.html.text.length, text.length);
  for (const spec of [analysis.html, ...analysis.styles, ...analysis.scripts, ...analysis.handlers]) {
    assertRoundTrips(spec);
  }
  return { text, analysis };
}

test('CRLF micro-fixture preserves line endings and maps all regions', () => {
  const { text, analysis } = checkDoc('crlf.gotmpl');
  assert.ok(text.includes('\r\n'));
  assert.equal((analysis.finalHtmlMask.match(/\r\n/g) ?? []).length, (text.match(/\r\n/g) ?? []).length);
  assert.equal(analysis.styles.length, 1);
  assert.equal(analysis.scripts.length, 1);
  assert.ok(analysis.scripts[0].text.includes('const user = /** @type {any} */ (null);'));
  assert.match(analysis.scripts[0].text, /const name = "x";/);
  assert.ok(!analysis.html.text.includes('{{'));
  assert.ok(analysis.html.text.includes('😀 '));
});

test('Unicode micro-fixture maps every copied segment', () => {
  const { analysis } = checkDoc('unicode.gotmpl');
  assert.equal(analysis.scripts.length, 1);
  assert.equal(analysis.styles.length, 1);
  assert.match(analysis.scripts[0].text, /"😀 日本語 x"/);
  assert.match(analysis.scripts[0].text, /"x"/);
});

test('edge-actions and nested branch micro-fixtures stay aligned', () => {
  const edge = checkDoc('edge-actions.gotmpl');
  assert.equal(edge.analysis.actions.length, 4);
  assert.equal(edge.analysis.actions[0].start, 0);
  assert.equal(edge.analysis.actions[edge.analysis.actions.length - 1].end, edge.text.length);
  assert.equal(edge.analysis.actions[3].raw, '{{- .User -}}');
  const nested = checkDoc('nested-branches.gotmpl');
  assert.equal(nested.analysis.actions.length, 10);
  assert.ok(!nested.analysis.html.text.includes('{{'));
  assert.ok(nested.analysis.html.text.includes('inactive'));
});

test('seam fixture mappings round-trip and placeholders reject edits', () => {
  const seam = fs.readFileSync(path.join(PHASE1, 'page.gotmpl'), 'utf8');
  const analysis = analyzeTemplate(seam);
  for (const spec of [analysis.html, ...analysis.styles, ...analysis.scripts, ...analysis.handlers]) {
    assertRoundTrips(spec);
  }
  const css = analysis.styles[0];
  const cssMap = new SourceMap(css.mappings);
  const placeholder = css.mappings.find((m) => !isCompletionEnabled(m.data));
  assert.ok(placeholder);
  const gen = placeholder.generatedOffsets[0];
  const hostSource = placeholder.sourceOffsets[0];
  const genLen = (placeholder.generatedLengths ?? placeholder.lengths)[0];
  // No completion mapping covers the virtual placeholder.
  assert.equal(Array.from(cssMap.toGeneratedLocation(gen, isCompletionEnabled)).length, 0);
  // Edit inside the placeholder is rejected; insertion at a boundary is allowed.
  assert.equal(mapVirtualRangeToHost(css.mappings, gen, gen + genLen), undefined);
  if (genLen > 2) assert.equal(mapVirtualRangeToHost(css.mappings, gen + 1, gen + 2), undefined);
  assert.equal(mapVirtualRangeToHost(css.mappings, gen + 1, gen + 1), undefined);
  const boundaryBefore = mapVirtualRangeToHost(css.mappings, gen, gen);
  assert.deepEqual(boundaryBefore, { start: hostSource, end: hostSource });
  const boundaryAfter = mapVirtualRangeToHost(css.mappings, gen + genLen, gen + genLen);
  assert.ok(boundaryAfter);
});

test('source-map validator and host edit validator enforce action boundaries', () => {
  const text = '<div class="a {{if .X}}b{{end}}">{{.User.Name}}</div>';
  const actions = scanTemplateActions(text);
  assert.equal(validateHostEdit(text, { start: 0, end: 4 }, actions), true);
  assert.equal(validateHostEdit(text, { start: 15, end: 25 }, actions), false); // overlaps {{if}}
  const first = actions[0];
  assert.equal(validateHostEdit(text, { start: first.start, end: first.start }, actions), true);
  assert.equal(validateHostEdit(text, { start: first.start + 1, end: first.start + 1 }, actions), false);
  assert.equal(validateHostEdit(text, { start: first.end, end: first.end }, actions), true);
  assert.equal(validateHostEdit(text, { start: first.end - 1, end: first.end + 1 }, actions), false);
  assert.equal(validateHostEdit(text, { start: 20, end: 10 }, actions), false);

  assert.equal(actionsPreserved('{{if .X}}<p>{{.Y}}</p>{{end}}', '{{if .X}}\n  <p>{{.Y}}</p>\n{{end}}'), true);
  assert.equal(actionsPreserved('{{ .User.Name }}', '{{.User.Name}}'), false);
  assert.equal(actionsPreserved('{{.X}}{{.Y}}', '{{.X}}'), false);
});

test('property/fuzz: scanner, masking, mappings, and validators never crash or corrupt actions', () => {
  // Small deterministic PRNG for repeatable fuzz-like coverage.
  let seed = 0x12345678;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  const pick = <T>(items: T[]): T => items[Math.floor(rand() * items.length)];
  const fragments = [
    '<div>', '</div>', '<p class="x">', '</p>', 'hello', '😀', '日本語', '\r\n', '\n', '  ',
    '{{.Title}}', '{{.User.Name}}', '{{if .Active}}', '{{else}}', '{{end}}', '{{range .Items}}',
    '{{- .X -}}', '{{/* c }} */}}', '<style>.a { color: {{.Color}}; }</style>',
    '<style>.b { display: block; }</style>', '<script>const x = {{.User}};</script>',
    '<script>console.</script>', '<button onclick="f({{.User}})">x</button>', '<pre>  raw  </pre>',
    '{{printf "%s}}" .X}}', '<div class="{{if .A}}a{{end}}">',
  ];
  for (let iter = 0; iter < 120; iter++) {
    const doc = Array.from({ length: 4 + Math.floor(rand() * 10) }, () => pick(fragments)).join('');
    const actions = scanTemplateActions(doc);
    // Scanner spans stay inside the document and cover their raw slices.
    for (const a of actions) {
      assert.ok(a.start >= 0 && a.end <= doc.length && a.end >= a.start);
      assert.equal(doc.slice(a.start, a.end), a.raw);
    }
    const analysis = analyzeTemplate(doc);
    assert.equal(analysis.finalHtmlMask.length, doc.length);
    const specs = [analysis.html, ...analysis.styles, ...analysis.scripts, ...analysis.handlers];
    for (const spec of specs) {
      assertRoundTrips(spec);
      // Random virtual ranges either map to a valid host range outside actions or are rejected.
      for (let n = 0; n < 8; n++) {
        const start = Math.floor(rand() * (spec.text.length + 1));
        const end = Math.min(spec.text.length, start + Math.floor(rand() * 8));
        const mapped = mapVirtualRangeToHost(spec.mappings, start, end);
        if (!mapped) continue;
        assert.ok(mapped.start >= 0 && mapped.end <= doc.length && mapped.end >= mapped.start);
        if (mapped.end > mapped.start) {
          for (const action of actions) {
            assert.ok(!(mapped.start < action.end && mapped.end > action.start), `${spec.id}: mapped range crossed action ${action.raw}`);
          }
        }
      }
    }
    // Random host edits: validator agrees with the action-overlap rule.
    for (let n = 0; n < 8; n++) {
      const s = Math.floor(rand() * (doc.length + 1));
      const e = Math.min(doc.length, s + Math.floor(rand() * 10));
      const ok = validateHostEdit(doc, { start: s, end: e }, actions);
      if (ok) {
        if (s === e) {
          for (const a of actions) assert.ok(!(s > a.start && s < a.end));
        } else {
          for (const a of actions) assert.ok(!(s < a.end && e > a.start));
        }
      }
    }
    void EMBEDDED_ENABLED;
  }
});

test('Phase 2 custom delimiters parse actions and validate action-content edits', () => {
  const text = '<div>\n[[with .User]]<span>[[.Name]]</span>[[end]]\n</div>';
  const actions = scanTemplateActions(text, { left: '[[', right: ']]' });
  assert.equal(actions.length, 3);
  assert.equal(actions[0].keyword, 'with');
  assert.equal(actions[1].raw, '[[.Name]]');
  const analysis = analyzeTemplate(text, { left: '[[', right: ']]' });
  assert.equal(analysis.html.text.length, text.length);
  assert.ok(!analysis.html.text.includes('[['));
  assert.equal(validateActionContentEdit(text, { start: text.indexOf('.Name'), end: text.indexOf('.Name') + 5 }, actions), true);
  assert.equal(validateActionContentEdit(text, { start: 0, end: 3 }, actions), false);
});
