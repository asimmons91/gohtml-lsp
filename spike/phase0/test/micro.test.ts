import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { SourceMap, isCompletionEnabled, type CodeMapping } from '@volar/language-core';
import { analyzeTemplate, type VirtualDocumentSpec } from '../src/template/virtualCode';
import { SPIKE_ROOT } from '../src/paths';

const MICRO = path.join(SPIKE_ROOT, 'fixtures', 'micro');

function readMicro(name: string): string {
  return fs.readFileSync(path.join(MICRO, name), 'utf8');
}

function assertRoundTrips(spec: VirtualDocumentSpec): void {
  const map = new SourceMap(spec.mappings);
  for (const mapping of spec.mappings) {
    if (!isCompletionEnabled(mapping.data)) continue;
    const sourceStart = mapping.sourceOffsets[0];
    const genStart = mapping.generatedOffsets[0];
    const length = mapping.lengths[0];
    const genLength = mapping.generatedLengths ?? mapping.lengths;
    assert.equal(genLength[0], length, `${spec.id}: copied mapping lengths must match`);
    // Test start and an interior offset (avoid only-boundary behavior).
    for (const delta of [0, Math.floor(length / 2), length - 1]) {
      if (delta < 0 || delta >= length) continue;
      const hostOffset = sourceStart + delta;
      const genOffset = genStart + delta;
      const genLocations = Array.from(map.toGeneratedLocation(hostOffset, isCompletionEnabled));
      assert.ok(
        genLocations.some(([offset, m]) => m === mapping && offset === genOffset),
        `${spec.id}: host ${hostOffset} should map to generated ${genOffset}`,
      );
      const hostLocations = Array.from(map.toSourceLocation(genOffset, isCompletionEnabled));
      assert.ok(
        hostLocations.some(([offset, m]) => m === mapping && offset === hostOffset),
        `${spec.id}: generated ${genOffset} should map back to host ${hostOffset}`,
      );
    }
  }
  // No completion-enabled mapping may cover a generated placeholder range.
  for (const mapping of spec.mappings) {
    if (isCompletionEnabled(mapping.data)) continue;
    const genStart = mapping.generatedOffsets[0];
    const genLength = (mapping.generatedLengths ?? mapping.lengths)[0];
    for (let offset = genStart; offset < genStart + genLength; offset++) {
      const mapped = Array.from(map.toGeneratedLocation(offset, isCompletionEnabled));
      // A disabled mapping's generated range must not be covered by an enabled mapping.
      assert.ok(
        !mapped.some(([, m]) => isCompletionEnabled(m.data)),
        `${spec.id}: generated placeholder offset ${offset} must not be completion-enabled`,
      );
    }
  }
}

function checkDoc(name: string) {
  const text = readMicro(name);
  const analysis = analyzeTemplate(text);
  assert.equal(analysis.finalHtmlMask.length, text.length, `${name}: HTML mask must preserve length`);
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
  // The masked HTML has no leftover action delimiters.
  assert.ok(!analysis.html.text.includes('{{'));
  assert.ok(analysis.html.text.includes('😀 '));
});

test('Unicode (emoji/CJK) micro-fixture maps every copied segment', () => {
  const { analysis } = checkDoc('unicode.gotmpl');
  assert.equal(analysis.scripts.length, 1);
  assert.equal(analysis.styles.length, 1);
  assert.match(analysis.scripts[0].text, /"😀 日本語 x"/);
  assert.match(analysis.scripts[0].text, /"x"/);
  assert.ok(analysis.actions.some((a) => a.raw === '{{.Title}}'));
});

test('edge-actions micro-fixture covers file-start, adjacent, and EOF actions', () => {
  const { text, analysis } = checkDoc('edge-actions.gotmpl');
  assert.equal(analysis.actions.length, 4);
  assert.equal(analysis.actions[0].start, 0);
  assert.equal(analysis.actions[analysis.actions.length - 1].end, text.length);
  assert.equal(analysis.actions[0].raw, '{{.Title}}');
  assert.equal(analysis.actions[3].raw, '{{- .User -}}');
  // No copied HTML mapping exists at the very first action position.
  const htmlMap = new SourceMap(analysis.html.mappings);
  assert.equal(Array.from(htmlMap.toGeneratedLocation(1, isCompletionEnabled)).length, 0);
});

test('nested branch micro-fixture keeps actions and HTML mask aligned', () => {
  const { text, analysis } = checkDoc('nested-branches.gotmpl');
  assert.equal(analysis.actions.length, 10);
  assert.equal(analysis.finalHtmlMask.length, text.length);
  assert.ok(!analysis.html.text.includes('{{'));
  assert.ok(analysis.html.text.includes('<section>'));
  assert.ok(analysis.html.text.includes('inactive'));
  for (const action of analysis.actions) {
    assert.equal(text.slice(action.start, action.end), action.raw);
  }
});

test('all copied mappings across micro and seam fixtures are sane', () => {
  const seam = fs.readFileSync(path.join(SPIKE_ROOT, 'fixtures', 'seam', 'page.gotmpl'), 'utf8');
  const analysis = analyzeTemplate(seam);
  for (const spec of [analysis.html, ...analysis.styles, ...analysis.scripts, ...analysis.handlers]) {
    assertRoundTrips(spec);
  }
  // Quick check that a generated CSS placeholder is not completion-enabled.
  const css = analysis.styles[0];
  const map = new SourceMap(css.mappings);
  const placeholder = css.mappings.find((m: CodeMapping) => !isCompletionEnabled(m.data));
  assert.ok(placeholder);
  const gen = placeholder.generatedOffsets[0];
  assert.equal(Array.from(map.toGeneratedLocation(gen, isCompletionEnabled)).length, 0);
});
