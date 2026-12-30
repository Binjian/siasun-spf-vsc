const assert = require('node:assert/strict');
const test = require('node:test');
const { TextDocument } = require('vscode-languageserver-textdocument');
const { createAnalyzer } = require('../out/analysis');
const { plusId } = require('../out/plus');
const { libraryCatalog } = require('../out/libraryLanguage');
const { SpfDocument } = require('../out/service');

let analyzer;
test.before(async () => { analyzer = await createAnalyzer(); });
test.after(() => analyzer.dispose());

const t = (kind, name = '', fields = [], length = 0) => ({ kind, name, fields, length });
const int = t('INT'), real = t('REAL'), double = t('DOUBLE'), bool = t('BOOL');
const point = t('STRUCT', 'Point', [['x', 'DOUBLE'], ['y', 'DOUBLE']]);
const handle = t('HANDLE', 'Counter');
const mode = t('ENUM', 'Mode', [['Idle', '0'], ['Run', '1'], ['Back', '-1']]);
const bytes = t('BUFFER', 'BYTE', [], 3);
const inout = (kind, n = 3) => t('INOUT', kind, [], n);
const label16 = t('STRING', '', [], 16);
const fn = (result_type, args) => ({
  parameters: Object.keys(args), input_types: Object.values(args), result_type,
});
const functions = {
  gain: fn(real, { x: real, positive: bool }),
  shift: fn(point, { input: point, delta: real }),
  total: fn(double, { samples: t('ARRAY', 'DOUBLE', [], 3) }),
  create: fn(handle, { n: int }), add: fn(int, { state: handle, increment: int }),
  twice: { parameters: ['x'], input_types: [], result_type: null },
};
const mock = (language, link) => ({ language, link, functions });
const parameters = {
  adjust: fn(int, { label: label16, values: inout('INT') }),
  transform: fn(mode, { mode, data: bytes, out: inout('BYTE') }),
  mix: fn(double, { gain: inout('REAL', 1), angle: inout('DOUBLE', 2), flag: inout('BOOL', 1) }),
  choose: fn(int, { label: label16, mode }),
};

function editor(text, dialect, catalog) {
  const doc = TextDocument.create('file:///test.spfplus', plusId, 1, text);
  const service = new SpfDocument(doc, dialect, analyzer, new Set(), libraryCatalog(catalog));
  const at = (key, n = 0) => doc.positionAt(text.lastIndexOf(key) + n);
  const end = doc.positionAt(text.length);
  return { service, at, end };
}

for (const dialect of ['rc4', 'rc5']) {
  const i = dialect === 'rc4' ? 'I1' : 'I[1]';
  const r = dialect === 'rc4' ? 'R1' : 'R[1]';
  const header = '; 机器人 🤖\r\nIMPORT LIBRARY a\r\n';
  const api = { a: { language: 'c', link: 'static', functions: parameters } };
  const issues = source => editor(header + source, dialect, api).service.diagnostics();
  const options = (source, snippets = false) => {
    const { service, end } = editor(header + source, dialect, api);
    return service.completions(end, snippets);
  };
  test(dialect + ' offers bounded argument snippets and enum names at the current parameter', () => {
    const ints = dialect === 'rc4' ? 'I2, I3, I4' : 'I[2], I[3], I[4]';
    const mixed = dialect === 'rc4' ? '[R2], [R3, R4], [I1]' : '[R[2]], [R[3], R[4]], [I[1]]';
    const start = i + ' = a.';
    const calls = options(start);
    assert.deepEqual(calls.map(item => item.label), ['adjust', 'transform', 'choose']);
    assert.equal(calls[0].insertText, 'adjust("", [' + ints + '])');
    assert.equal(calls[1].insertText, 'transform("Idle", [0, 0, 0], [' + ints + '])');
    assert.match(options(start, true)[1].insertText, /^transform\(\$\{1:"Idle"\}, \[\$\{2:0\}/);
    assert.equal(options(r + ' = a.')[0].insertText, 'mix(' + mixed + ')');
    for (const item of calls) assert.deepEqual(issues(start + item.insertText), []);
    assert.deepEqual(issues(r + ' = a.mix(' + mixed + ')'), []);
    const members = options(start + 'transform(');
    assert.deepEqual(members.map(m => m.insertText), ['"Idle"', '"Run"', '"Back"']);
    assert.equal(options(start + 'transform("R')[1].insertText, 'Run"');
    assert.deepEqual(options(start + 'choose("//,:);", '), members);
    assert.deepEqual(options(start + 'choose("thi'), []);
    assert.deepEqual(options(start + 'choose("a", "Run") ; ' + start), []);
    assert.deepEqual(options('ALIAS next = I[1]\nnext = a.')[0].insertText, calls[0].insertText);
    assert.equal(options('$local = a.').length, 1);
  });

  test(dialect + ' ignores comment markers, escapes and brackets inside JSON strings', () => {
    const source = header + String.raw`I1 = a.choose("x\"//;,)]MOVJ", "Run") // done`;
    const { service, at, end } = editor(source, dialect, api);
    assert.deepEqual(service.diagnostics(), []);
    assert.equal(service.signatureHelp(at('MOVJ')).activeParameter, 0);
    assert.equal(service.signatureHelp(at('"Run"')).activeParameter, 1);
    assert.equal(service.signatureHelp(end), null);
    assert.equal(service.hover(at('MOVJ')), null);
    assert.match(service.hover(at('choose')).contents.value, /STRING\[16 UTF-8 bytes\].*ENUM Mode .*Run=1/);
    assert.deepEqual(service.completions(at('MOVJ'), false), []);
    assert.deepEqual(service.completions(end, false), []);
    const jobs = editor(header + 'I1 = a.choose("x: CALL ', dialect, api);
    assert.equal(jobs.service.needsJobs(jobs.end), false);
  });

  test(dialect + ' validates UTF-8 bounds, enum names, byte widths and writable register identity', () => {
    const valid = 'ALIAS last = I[3]\nI4 = a.adjust("关节关节轴a", [I[1], I2, last])\n' +
      'I5 = a.transform("Run", [I3, I2, 255], [I[1], I2, last])\n' +
      'I6 = a.choose("\\ud83d\\ude80", -1)\nI7 = a.choose("", I5)\nI8 = a.choose("🚀🚀🚀🚀", 0)';
    assert.deepEqual(issues(valid), []);
    for (const [bad, expected] of [
      ['I4 = a.adjust("关节关节轴ab", [I1, I2, I3])', /16 UTF-8 bytes/],
      ['I4 = a.choose("\\u0000", 0)', /NUL/],
      ['I4 = a.choose("\\ud800", 0)', /Unicode surrogate/],
      ['I4 = a.choose(123, 0)', /STRING/],
      ['I4 = a.choose("a", "run")', /ENUM Mode member/],
      ['I4 = a.choose("", 2)', /ENUM Mode value/],
      ['I4 = a.choose("", R1)', /ENUM Mode/],
      ['I4 = a.transform(0, [0, 1], [I1, I2, I3])', /BUFFER BYTE\[3\]/],
      ['I4 = a.transform(0, [0, 1, -1], [I1, I2, I3])', /0\.\.255/],
      ['I4 = a.transform(0, [0, 256, 2], [I1, I2, I3])', /0\.\.255/],
      ['I4 = a.transform(0, [R1, 1, 2], [I1, I2, I3])', /Expected INT/],
      ['I4 = a.adjust("", [I1, I2])', /INOUT INT\[3\]/],
      ['I4 = a.adjust("", [I1, I2, 3])', /writable I/],
      ['I4 = a.adjust("", [I1, I2, I3 + 1])', /writable I/],
      ['CONST n = 2\nI4 = a.adjust("", [I1, I2, n])', /writable I/],
      ['ALIAS n = R2\nI4 = a.adjust("", [I1, I2, n])', /writable I/],
      ['I4 = a.adjust("", [I1, I2, I[1]])', /Duplicate INOUT/],
      ['ALIAS n = I[1]\nI4 = a.adjust("", [I1, I2, n])', /Duplicate INOUT/],
      ['ALIAS n = I[3]\nn = a.adjust("", [I1, I2, I3])', /overlaps/],
      ['R4 = a.mix([R1], [R2, R[1]], [I1])', /Duplicate INOUT/],
      ['R4 = a.mix([I1], [R2, R3], [I1])', /writable R/],
      ['R4 = a.mix([R1], [R2, R3], [R5])', /writable I/],
      ['$m = a.transform("Idle", [1, 2, 3], [I1, I2, I3])', /ENUM result requires an I/],
    ]) {
      const messages = issues(bad).map(item => item.message);
      assert.ok(messages.some(m => expected.test(m)), bad + ' ' + JSON.stringify(messages));
    }
  });
  const valid = header + r + ' = a.gain(1.0, TRUE)\n' +
    '$p = a.shift({y: 2, x: -0.5}, ' + r + ')\nR2 = a.total([$p.x, $p.y, 2.0])\n' +
    '$c = a.create(1)\n' + i + ' = a.add($c, 2)';

  for (const language of ['c', 'cpp', 'rust']) for (const link of ['static', 'dynamic']) {
    const label = [dialect, language, link].join(' ');
    const catalog = { a: mock(language, link), b: mock(language, link) };
    const complete = (source, snippets = false) => {
      const { service, end } = editor(source, dialect, catalog);
      return service.completions(end, snippets);
    };
    test(label + ' supplies signatures, definitions, field and bank-aware completions', () => {
      const { service, at } = editor(valid, dialect, catalog);
      assert.deepEqual(service.diagnostics(), []);
      assert.match(service.hover(at('shift')).contents.value, /a\.shift\(input: Point/);
      assert.match(service.hover(at('shift')).contents.value, new RegExp(link));
      assert.equal(service.definitions(at('a.add'))[0].range.start.line, 1);
      assert.equal(service.definitions(at('$p.y'))[0].range.start.line, 3);
      assert.equal(service.references(at('a.add'), false).length, 5);
      assert.equal(service.signatureHelp(at('x: -0.5')).activeParameter, 0);
      assert.equal(service.signatureHelp(at('}, ', 3)).activeParameter, 1);
      assert.equal(service.signatureHelp(at('$p.y')).activeParameter, 0);
      assert.equal(service.signatureHelp(at('$c, ', 4)).activeParameter, 1);
      assert.deepEqual(complete(header + 'IMPORT LIBRARY ').map(item => item.label), ['b']);
      assert.equal(complete(header + r + ' = a.').find(item => item.label === 'total').insertText,
        'total([0.0, 0.0, 0.0])');
      assert.equal(complete(header + '$p = a.s').find(item => item.label === 'shift').insertText,
        'shift({x: 0.0, y: 0.0}, 0.0)');
      assert.equal(complete(header + i + ' = a.', true).find(item => item.label === 'twice').insertText,
        'twice($' + '{1:0})');
      assert.equal(complete(valid + '\n' + i + ' = a.').find(item => item.label === 'add').insertText,
        'add($c, 0)');
      assert.deepEqual(complete(valid + '\nR3 = a.total([$p.').map(item => item.label), ['x', 'y']);
      assert.ok(complete(header + i + ' = ').some(item => item.label === 'a.twice'));
      for (const text of [i + ' = b.', r + ' = b.', 'CALL a.', 'IF a.', '// ' + i + ' = a.',
        'HOST C t() -> INT\n    ' + i + ' = a.']) assert.deepEqual(complete(header + text), []);
    });

    test(label + ' diagnoses typed operand, import, field and ownership errors', () => {
      for (const [bad, expected] of [
        ['IMPORT LIBRARY a', /Duplicate library/],
        ['IMPORT LIBRARY extra', /Unknown library extra/],
        [i + ' = b.twice(2)', /Missing IMPORT LIBRARY b/],
        [i + ' = a.toString(0)', /Unknown export a.toString/],
        [i + ' = a.twice(1, 2)', /Expected 1 arguments/],
        [r + ' = a.twice(1)', /requires an I/],
        [i + ' = a.gain(1, FALSE)', /requires an R/],
        [r + ' = a.gain(1.5, 3)', /Expected BOOL/],
        [r + ' = a.total([1, 2])', /DOUBLE\[3\]/],
        ['$pt = a.shift({y: 2, y: 1}, 2.0)', /repeated field/],
        ['$pt = a.shift({y: 2}, 2.0)', /Missing Point fields/],
        ['$pt = a.shift({x: 1, y: 2}, 2.0)\nR2 = a.total([$pt.z, 1, 2])', /Unknown field z/],
        ['IMPORT LIBRARY b\n$h = a.create(1)\nI2 = b.add($h, 1)', /belongs to library a/],
        ['$h = a.create(1)\n$h = a.shift({x: 1, y: 2}, 1.0)', /Conflicting library types/],
        [i + ' = a.add(1, 3)', /Expected HANDLE/],
        [i + ' = a.add($unknown, 1)', /Unknown library local/],
      ]) {
        const issues = editor(header + bad, dialect, catalog).service.diagnostics();
        assert.ok(issues.some(item => expected.test(item.message)), bad + JSON.stringify(issues));
      }
    });
  }

  test(dialect + ' unresolved import metadata stays inert and does not misclassify library names as HOST', () => {
    const { service } = editor(valid, dialect);
    assert.deepEqual(service.diagnostics(), []);
    const source = header + i + ' = a.';
    const bare = editor(source, dialect);
    assert.deepEqual(bare.service.completions(bare.end, true), []);
    assert.equal(libraryCatalog({ a: { language: 'c', link: 'static', functions: { call: { parameters: [1] } } } }), undefined);
    assert.equal(libraryCatalog({ bad: { language: 'c', link: 'dynamic', functions: {
      make: fn(t('ARRAY', 'DOUBLE', [], 2000), {}),
    } } }), undefined);
  });
}

test('inert catalog validation rejects unsafe type shapes and excessive argument widths', () => {
  const catalog = fn => libraryCatalog({ a: { language: 'c', link: 'static', functions: { select: fn } } });
  for (const invalid of [
    t('STRING'), t('STRING', '', [], 65), t('STRING', 'INT', [], 3), t('BUFFER', 'INT', [], 3),
    inout('HANDLE'), inout('INT', 0), inout('BOOL', 2.5), t('ENUM', 'Mode', [['Run', '2147483648']]),
    t('ENUM', 'Mode', [['Run', '-2147483649']]), t('ENUM', 'Mode', [['Run', '0'], ['Run', '1']]),
    t('ENUM', 'Mode', [['Run', '01']]), t('ENUM', 'Mode', [['Run', '0}']]),
  ]) assert.equal(catalog(fn(int, { data: invalid })), undefined);
  for (const invalid of [bytes, inout('INT'), label16]) assert.equal(catalog(fn(invalid, {})), undefined);
  const block = inout('BOOL', 64);
  assert.equal(catalog(fn(int, { a: block, b: block, c: block, d: block, e: int })), undefined);
  assert.ok(catalog(fn(mode, { mode, label16, bytes, values: block })));
});
