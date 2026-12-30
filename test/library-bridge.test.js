// Opt in with a trusted typed_demo.py --build-only SDK and an isolated Python installation.
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { TextDocument } = require('vscode-languageserver-textdocument');
const { createAnalyzer } = require('../out/analysis');
const { runLibraryTool, runGuidanceTool } = require('../out/editorTools');
const { plusId } = require('../out/plus');
const { SpfDocument } = require('../out/service');

const python = process.env.SPF_TEST_PYTHON || process.env.SPF_HOST_TEST_PYTHON;
const sdk = process.env.SPF_LIBRARY_DEMO_SDK;
const parameters = process.env.SPF_PARAMETER_DEMO_SDK;
const enabled = !!(python && sdk);
const imports = ['geometry', 'optimization', 'filtering'];
const fixture = () => fs.readFileSync(path.join(path.dirname(sdk), 'program.spfplus'), 'utf8');
const inspect = (request) => runLibraryTool(python, { mode: 'inspect-libraries', ...request });
const check = (request) => runLibraryTool(python, { mode: 'check-libraries', ...request });
const run = (request) => runLibraryTool(python, { mode: 'run-libraries', ...request });

// parameters_demo.py --build-only emits both programs and all three SDKs.
for (const dialect of ['rc4', 'rc5']) for (const link of ['static', 'dynamic']) {
  for (const buffers of [false, true]) {
    const file = buffers ? 'buffers.spfplus' : 'program.spfplus';
    test([dialect, link, 'C/C++/Rust parameter inspection and copyback', file].join(' '),
      { skip: !(python && parameters) }, async t => {
        const source = fs.readFileSync(path.join(path.dirname(parameters), file), 'utf8');
        const request = { source, dialect, link, manifest: parameters };
        const view = await inspect(request);
        assert.equal(view.error, undefined);
        assert.equal(view.trace, undefined);
        const { libraries, fingerprint } = view;
        assert.deepEqual(view.imports, imports);
        assert.deepEqual(Object.values(libraries).map(l => l.language), ['c', 'cpp', 'rust']);
        assert.ok(Object.values(libraries).every(l => l.link === link));
        assert.equal(require('../out/libraryLanguage').libraryCatalog(libraries), libraries);
        const analyzer = await createAnalyzer();
        t.after(() => analyzer.dispose());
        const editor = text => {
          const doc = TextDocument.create('file:///parameters.spfplus', plusId, 1, text);
          return { api: new SpfDocument(doc, dialect, analyzer, new Set(), libraries), end: doc.positionAt(text.length) };
        };
        assert.deepEqual(editor(source).api.diagnostics(), []);
        assert.deepEqual(await check({ source, dialect, libraries }), { imports });
        const reg = n => dialect === 'rc4' ? 'I' + n : 'I[' + n + ']';
        const calls = [];
        for (const [name, prefix] of [['geometry', 'c_'], ['optimization', ''], ['filtering', 'rust_']]) {
          const symbol = prefix + (buffers ? 'transform' : 'adjust');
          calls.push(name + '.' + symbol);
          const fn = libraries[name].functions[symbol];
          assert.deepEqual(fn.input_types.map(t => [t.kind, t.length]), buffers
            ? [['ENUM', 0], ['BUFFER', 3], ['INOUT', 3]] : [['STRING', 16], ['INOUT', 3]]);
          assert.equal(fn.input_types.at(-1).name, buffers ? 'BYTE' : 'INT');
          assert.equal(fn.result_type.kind, buffers ? 'ENUM' : 'INT');
          const start = 'IMPORT LIBRARY ' + name + '\n' + reg(4) + ' = ' + name + '.';
          const { api, end } = editor(start);
          const item = api.completions(end, false).find(item => item.label === symbol);
          assert.match(item.detail, buffers ? /ENUM Mode .*BUFFER BYTE\[3\].*INOUT BYTE/ : /STRING.*INOUT INT/);
          assert.deepEqual(editor(start + item.insertText).api.diagnostics(), []);
          const bad = start + symbol + (buffers ? '("Run", [1, 2, 256], ' : '("关节关节关节", ') + '[I1, I2, I3])';
          assert.ok(editor(bad).api.diagnostics().some(d => d.range.start.line === 1));
          const failure = await check({ dialect, libraries, source: bad });
          assert.equal(failure.line, 2);
          assert.match(failure.error, buffers ? /BUFFER/ : /UTF-8/);
        }
        const result = await run({ ...request, fingerprint, allow: imports });
        assert.equal(result.error, undefined);
        assert.equal(result.steps, 8);
        assert.deepEqual(result.trace.map(call => call.name), calls);
        assert.deepEqual(result.trace.map(call => call.arguments), buffers ? [
          [1, [0, 128, 255], [1, 2, 3]], [0, [255, 1, 129], [2, 131, 3]], [1, [254, 127, 0], [1, 132, 132]],
        ] : [['arm', [1, 2, 3]], ['关节', [4, 5, 6]], ['轴1', [10, 11, 12]]]);
        assert.deepEqual(result.trace.map(call => call.inout), buffers
          ? [{ out: [2, 131, 3] }, { out: [1, 132, 132] }, { out: [0, 4, 133] }]
          : [{ values: [4, 5, 6] }, { values: [10, 11, 12] }, { values: [14, 15, 16] }]);
        const final = buffers ? [0, 4, 133, 0, 1, 0] : [14, 15, 16, 15, 33, 45];
        assert.deepEqual(result.trace.map(call => call.result), final.slice(3));
        assert.deepEqual([1, 2, 3, 4, 5, 6].map(n => result.registers[reg(n)]), final);
        if (process.env.SPF_GUIDANCE_TEST_PYTHON) {
          const slots = ['I[1]', 'I[2]', 'I[3]'];
          const steps = [
            ...[1, 2, 3].map(register => ({ op: 'set', register, value: register })),
            ...calls.map((fn, index) => ({
              op: 'library', function: fn, destination: 'I[' + (index + 4) + ']',
              arguments: buffers ? { mode: 'Run', data: [0, 128, 255], out: slots } : { label: '轴', values: slots },
            })),
          ];
          const draft = await runGuidanceTool(process.env.SPF_GUIDANCE_TEST_PYTHON, {
            libraries, language: 'plus', dialect, provider: 'offline', format: 'plan', prompt: JSON.stringify({ steps }),
          }, new AbortController().signal);
          assert.equal(draft.registers, undefined);
          assert.deepEqual(editor(draft.source).api.diagnostics(), []);
          assert.deepEqual(await check({ source: draft.source, dialect, libraries }), { imports });
        }
      });
  }
}

for (const dialect of ['rc4', 'rc5']) for (const link of ['static', 'dynamic']) {
  test(dialect + ' ' + link + ' uses the same C, C++ and Rust types for discovery, editing and execution',
    { skip: !enabled }, async t => {
      const source = fixture();
      const request = { source, dialect, link, manifest: sdk };
      const view = await inspect(request);
      assert.equal(view.error, undefined);
      assert.equal(view.trace, undefined);
      assert.equal(view.registers, undefined);
      assert.deepEqual(view.imports, imports);
      assert.equal(view.files.length, 7);
      assert.match(view.fingerprint, /^[a-f0-9]{64}$/);
      const libraries = view.libraries;
      assert.deepEqual(Object.values(libraries).map(l => l.language), ['c', 'cpp', 'rust']);
      assert.ok(Object.values(libraries).every(l => l.link === link));
      assert.doesNotMatch(JSON.stringify(libraries), /link_name|\.dll|\.so"|\.h"|\.a"|manifest|fingerprint/);
      const analyzer = await createAnalyzer();
      t.after(() => analyzer.dispose());
      const service = text => {
        const doc = TextDocument.create('file:///demo.spfplus', plusId, 1, text);
        return { api: new SpfDocument(doc, dialect, analyzer, new Set(), libraries), end: doc.positionAt(text.length) };
      };
      assert.deepEqual(service(source).api.diagnostics(), []);
      const reg = i => dialect === 'rc4' ? 'R' + i : 'R[' + i + ']';
      for (const [name, prefix] of [['geometry', 'c_'], ['optimization', ''], ['filtering', 'rust_']]) {
        const total = prefix + 'total';
        assert.equal(libraries[name].functions[total].input_types[0].length, 3);
        const start = 'IMPORT LIBRARY ' + name + '\n' + reg(1) + ' = ' + name + '.';
        const { api, end } = service(start);
        const completion = api.completions(end, false).find(item => item.label === total);
        assert.equal(completion.insertText, total + '([0.0, 0.0, 0.0])');
        const bad = start + total + '([1.0])';
        assert.ok(service(bad).api.diagnostics().some(d => d.range.start.line === 1));
        const failure = await check({ dialect, libraries, source: bad });
        assert.equal(failure.line, 2);
        assert.match(failure.error, /ARRAY/);
      }
      const checked = await check({ dialect, libraries, source });
      assert.deepEqual(checked, { imports });
      const result = await run({ ...request, fingerprint: view.fingerprint, allow: [...imports].reverse() });
      assert.equal(result.error, undefined);
      assert.equal(result.steps, 30);
      assert.equal(result.trace.length, 28);
      assert.deepEqual(result.trace.map(c => c.line), source.split(/\r?\n/)
        .flatMap((line, index) => line.includes(' = ') && !line.startsWith('//') ? [index + 1] : []));
      assert.deepEqual(result.trace[2].result, [2, 0.75]);
      assert.deepEqual(result.trace.slice(13, 16).map(c => c.result), ['<handle>', '<handle>', '<handle>']);
      assert.ok(result.trace.slice(16).every(c => c.arguments[0] === '<handle>'));
      assert.deepEqual(result.trace.slice(19, 22).map(c => c.result), [19, 13, 112]);
      assert.deepEqual([1, 2, 3, 4, 5, 6].map(n => result.registers[reg(n)]), [2.5, 5.25, 5, -1.75, -10, -13]);
      assert.ok(Object.keys(result.registers).every(key => /^[IR]/.test(key)));
      if (process.env.SPF_GUIDANCE_TEST_PYTHON) {
        // The plan uses portable bracketed SPF+ operands for both dialects.
        const operation = { op: 'library', function: 'geometry.c_gain', destination: 'R[1]',
          arguments: { value: 1.25, positive: true } };
        const draft = await runGuidanceTool(process.env.SPF_GUIDANCE_TEST_PYTHON, {
          libraries, language: 'plus', dialect, provider: 'offline', format: 'plan',
          prompt: JSON.stringify({ steps: [operation] }),
        }, new AbortController().signal);
        assert.match(draft.source, /IMPORT LIBRARY geometry/);
        assert.equal(draft.registers, undefined);
        assert.equal((await check({ source: draft.source, dialect, libraries })).error, undefined);
      }
    });
}

test('a cached API supports incomplete source and checks with the SDK unavailable', { skip: !enabled }, async () => {
  const dialect = 'rc4';
  const source = 'IMPORT LIBRARY geometry\nR1 = geometry.';
  const view = await inspect({ source, dialect, link: 'static', manifest: sdk });
  assert.ok(view.error && view.libraries.geometry);
  const result = await check({
    dialect, source: source + 'c_gain(0.5, TRUE)', manifest: 'not-available.toml', libraries: view.libraries,
  });
  assert.deepEqual(result, { imports: ['geometry'] });
});

test('execution checks imports before manifest access, and denies changed approvals', { skip: !enabled }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spf-review-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const manifest = path.join(root, 'spf-libraries.toml');
  fs.writeFileSync(manifest, '[libraries.a]\nlanguage="c"\nheader="api.h"\nexports=["scale"]\nstatic="api.a"\n');
  fs.writeFileSync(path.join(root, 'api.h'), 'int scale(int x);\n');
  // A broken archive is sufficient for inspection and must never reach the linker.
  fs.writeFileSync(path.join(root, 'api.a'), 'unloadable');
  const source = 'IMPORT LIBRARY a\nI1 = a.scale(2)';
  const input = { source, manifest, dialect: 'rc5', link: 'static' };
  const inspection = await inspect(input);
  assert.equal(inspection.error, undefined);
  assert.equal(inspection.libraries.a.functions.scale.result_type, null);
  assert.deepEqual(await check({ ...input, libraries: inspection.libraries }), { imports: ['a'] });
  const request = { ...input, allow: ['a'], fingerprint: inspection.fingerprint };
  for (const allow of [undefined, 'a', [], ['b'], ['a', 'a'], ['a', 'b']]) {
    assert.match((await run({ ...request, manifest: 'missing', allow })).error, /Approve/);
  }
  assert.match((await run({ ...request, fingerprint: undefined })).error, /Inspect/);
  for (const change of [{ source: source + '\n' }, { scratch: [99] }, { dialect: 'rc4' }, { fingerprint: 'stale' }]) {
    assert.match((await run({ ...request, ...change })).error, /changed/);
  }
  for (const file of ['api.h', 'api.a', 'spf-libraries.toml']) {
    const target = path.join(root, file);
    const data = fs.readFileSync(target);
    fs.appendFileSync(target, '\n');
    assert.match((await run(request)).error, /changed/);
    fs.writeFileSync(target, data);
  }
  const mixed = { ...input, source: source + '\nHOST PYTHON inline() -> INT\n    return 1\nENDHOST\nI2 = inline()' };
  const view = await inspect(mixed);
  assert.equal(view.error, undefined);
  assert.match((await run({ ...mixed, allow: ['a'], fingerprint: view.fingerprint })).error, /inline HOST/);
});

test('stale handle fault maps to the reached SPF+ source line', { skip: !enabled }, async () => {
  const request = { dialect: 'rc4', manifest: sdk, link: 'dynamic',
    source: ['IMPORT LIBRARY geometry', '$value = geometry.c_create(21)',
      'I1 = geometry.c_release($value)', 'I2 = geometry.c_read($value)'].join('\n') };
  const view = await inspect(request);
  const result = await run({ ...request, allow: view.imports, fingerprint: view.fingerprint });
  assert.match(result.error, /released handle/);
  assert.equal(result.line, 4);
  assert.equal(result.registers, undefined);
});
