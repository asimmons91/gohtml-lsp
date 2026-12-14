import test from 'node:test';
import assert from 'node:assert/strict';
import { SourceMap, isCompletionEnabled } from '@volar/language-core';
import { findActionAt, scanTemplateActions, trimmedContent } from '../src/template/scanner';
import { scanHtml } from '../src/template/htmlScan';
import { analyzeTemplate, createSnapshot, GotmplVirtualCode } from '../src/template/virtualCode';
import { forEachEmbeddedCode } from '@volar/language-core';

test('scanner finds fixture actions and respects strings/comments/trim markers', () => {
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
  for (const action of actions) {
    assert.equal(text.slice(action.start, action.end), action.raw);
    assert.equal(action.terminated, true);
  }
  const trim = trimmedContent(text, actions[0].contentStart, actions[0].contentEnd);
  assert.equal(trim.text, '.User.Name');
  assert.equal(actions[0].raw.slice(trim.start - actions[0].start, trim.end - actions[0].start), '.User.Name');
});

test('scanner handles incomplete actions and boundaries', () => {
  const text = '<h1>{{.User.';
  const actions = scanTemplateActions(text);
  assert.equal(actions.length, 1);
  const a = actions[0];
  assert.equal(a.terminated, false);
  assert.equal(a.end, text.length);
  assert.equal(findActionAt(actions, text.length)?.kind, 'expression');
  assert.equal(findActionAt(actions, 0), undefined);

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
  // Actions inside text become spaces, inside attribute values become x.
  const classAttrStart = doc.indexOf('card {{if');
  assert.equal(
    analysis.html.text.slice(classAttrStart, classAttrStart + 'card {{if .Active}}'.length),
    'card ' + 'x'.repeat('{{if .Active}}'.length),
  );
  // Embedded docs.
  assert.equal(analysis.styles.length, 2); // style block + style attribute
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

  // Placeholder mappings never offer completion; copied segments round-trip.
  for (const spec of [analysis.styles[0], analysis.styles[1], analysis.scripts[0], analysis.handlers[0]]) {
    const placeholders = spec.mappings.filter((m) => !isCompletionEnabled(m.data));
    assert.ok(placeholders.length > 0, `${spec.id} should have disabled placeholder mappings`);
    for (const mapping of placeholders) {
      assert.equal(mapping.data.verification, false);
      assert.equal(mapping.data.navigation, false);
    }
    const map = new SourceMap(spec.mappings);
    for (let gen = 0; gen < spec.text.length; gen++) {
      const generatedLocations = Array.from(map.toGeneratedLocation(gen, isCompletionEnabled));
      // Only inspect positions that map from host copied text.
      for (const [genOffset] of generatedLocations) {
        const back = Array.from(map.toSourceLocation(genOffset, isCompletionEnabled));
        assert.ok(back.length > 0, `${spec.id} generated offset ${genOffset} should map back`);
      }
    }
  }
  // HTML mappings: positions outside actions round-trip; action positions don't map for HTML service.
  const htmlMap = new SourceMap(analysis.html.mappings);
  const actionOff = doc.indexOf('{{if .Active}}') + 4;
  assert.equal(Array.from(htmlMap.toGeneratedLocation(actionOff, isCompletionEnabled)).length, 0);
  const copiedOff = doc.indexOf('card') + 1;
  const generated = Array.from(htmlMap.toGeneratedLocation(copiedOff, isCompletionEnabled));
  assert.ok(generated.length > 0);
  assert.equal(generated[0][0], copiedOff);
});

test('only real HTML event-handler attributes become TypeScript handler documents', () => {
  const doc = [
    '<div only="not js" once="not js" one="not js" on="not js">',
    '<button onclick="console.log(1)" onkeydown="console.log(2)">x</button>',
    '</div>',
  ].join('');
  const analysis = analyzeTemplate(doc);
  assert.equal(analysis.handlers.length, 2);
  assert.deepEqual(analysis.handlers.map((h) => h.text), [
    'function __gohtml_handler(this: any, event: any) {\nconsole.log(1)\n}',
    'function __gohtml_handler(this: any, event: any) {\nconsole.log(2)\n}',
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

test('no Phase 0 mapping enables formatting', () => {
  const doc = [
    '<style>.a { color: {{.Color}}; }</style>',
    '<p>{{.Title}}</p>',
    '<button onclick="console.log({{.User}})">x</button>',
    '<script>const u = {{.User}};</script>',
  ].join('\n');
  const analysis = analyzeTemplate(doc);
  for (const spec of [analysis.html, ...analysis.styles, ...analysis.scripts, ...analysis.handlers]) {
    assert.ok(spec.mappings.length > 0, `${spec.id} should have mappings`);
    assert.ok(spec.mappings.every((mapping) => mapping.data.format === false), `${spec.id} should not enable formatting`);
  }
  const code = new GotmplVirtualCode(createSnapshot(doc));
  for (const virtualCode of forEachEmbeddedCode(code)) {
    assert.ok(virtualCode.mappings.every((mapping) => mapping.data.format === false));
  }
});

test('virtual code exposes root and embedded language ids and updates cleanly', () => {
  const initial = '<h1>{{.Title}}</h1><style>.a { color: red; }</style><script>console.</script>';
  const code = new GotmplVirtualCode(createSnapshot(initial));
  assert.equal(code.id, 'root');
  assert.equal(code.languageId, 'gotmpl');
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
  // The masked HTML contains no action delimiters and preserves branch text.
  assert.ok(analysis.html.text.includes('<p>none</p>'));
  assert.ok(analysis.html.text.includes('{{end}}{{else}}') === false);
  // Nested branch actions were all found.
  assert.equal(analysis.actions.length, 10);
});
