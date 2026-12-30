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
