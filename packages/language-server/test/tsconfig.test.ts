import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_CONFIG } from '../src/config/index';
import { computeSyntheticTsconfig, defaultSyntheticTsconfig } from '../src/server/tsconfig';

test('synthetic tsconfig defaults, real tsconfig pass-through, object and path overrides', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gohtml-tsconfig-'));
  try {
    // No tsconfig: synthesize ES2022/ESNext + DOM + allowJs/checkJs + Bundler defaults.
    const synthesized = computeSyntheticTsconfig(dir, DEFAULT_CONFIG);
    assert.ok(synthesized);
    const parsed = JSON.parse(synthesized);
    assert.equal(parsed.compilerOptions.target, 'ES2022');
    assert.equal(parsed.compilerOptions.module, 'ESNext');
    assert.equal(parsed.compilerOptions.moduleResolution, 'Bundler');
    assert.equal(parsed.compilerOptions.allowJs, true);
    assert.equal(parsed.compilerOptions.checkJs, true);
    assert.deepEqual(parsed.compilerOptions.lib, ['ES2022', 'DOM']);
    assert.ok(parsed.include.includes('**/*.gotmpl'));
    assert.ok(parsed.include.includes('**/*.gohtml'));
    assert.ok(parsed.include.includes('**/*.tmpl'));
    assert.ok(!parsed.include.includes('**/*.html'));

    // Real tsconfig exists and no override: leave it to Volar/TypeScript.
    fs.writeFileSync(path.join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { target: 'ES2020' } }));
    assert.equal(computeSyntheticTsconfig(dir, DEFAULT_CONFIG), undefined);

    // Config object override merges over synthesized defaults.
    const objectOverride = computeSyntheticTsconfig(dir, {
      ...DEFAULT_CONFIG,
      tsconfig: { compilerOptions: { baseUrl: '.', paths: { '@lib/*': ['lib/*'] } } },
    });
    assert.ok(objectOverride);
    const parsedObject = JSON.parse(objectOverride);
    assert.equal(parsedObject.compilerOptions.target, 'ES2022');
    assert.equal(parsedObject.compilerOptions.allowJs, true);
    assert.deepEqual(parsedObject.compilerOptions.paths, { '@lib/*': ['lib/*'] });

    // Config string path override loads a custom file and merges defaults.
    fs.writeFileSync(
      path.join(dir, 'tsconfig.app.json'),
      JSON.stringify({ compilerOptions: { strict: false, target: 'ES2021' }, include: ['src/**/*.ts'] }),
    );
    const pathOverride = computeSyntheticTsconfig(dir, { ...DEFAULT_CONFIG, tsconfig: 'tsconfig.app.json' });
    assert.ok(pathOverride);
    const parsedPath = JSON.parse(pathOverride);
    assert.equal(parsedPath.compilerOptions.strict, false);
    assert.equal(parsedPath.compilerOptions.target, 'ES2021');
    assert.equal(parsedPath.compilerOptions.allowJs, true);
    assert.deepEqual(parsedPath.include, ['src/**/*.ts']);

    // Template extension globs follow the resolved config (e.g. .html opt-in).
    const withHtml = defaultSyntheticTsconfig({ ...DEFAULT_CONFIG, templateExtensions: ['.gotmpl', '.html'] });
    assert.ok(withHtml.include.includes('**/*.html'));
    assert.ok(!withHtml.include.includes('**/*.tmpl'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
