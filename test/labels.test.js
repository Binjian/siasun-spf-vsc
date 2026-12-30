const assert = require('node:assert/strict');
const test = require('node:test');
const { LSPErrorCodes, ResponseError } = require('vscode-languageserver/node');
const { TextDocument } = require('vscode-languageserver-textdocument');
const { createAnalyzer } = require('../out/analysis');
const { prepareRename, references, renameLabel } = require('../out/labels');

let analyzer;
test.before(async () => { analyzer = await createAnalyzer(); });
test.after(() => analyzer.dispose());

function program(dialect, text) {
  const doc = TextDocument.create('file:///jobs/test.spf', 'siasun-spf', 4, text);
  const analysis = analyzer.analyze(text, dialect);
  const at = (needle, delta = 0) => {
    assert.ok(text.includes(needle));
    return doc.positionAt(text.indexOf(needle) + delta);
  };
  return {
    at, doc,
    find: (position, include = true) => references(doc, analysis, position, include).map(location => {
      assert.equal(location.uri, doc.uri);
      return doc.getText(location.range);
    }),
    prepare: position => prepareRename(doc, analysis, position, dialect),
    rename(position, name, checker = analyzer) {
      const result = renameLabel(doc, analysis, position, dialect, name, checker);
      if (!result) return null;
      assert.deepEqual(Object.keys(result.changes), [doc.uri]);
      return TextDocument.applyEdits(doc, result.changes[doc.uri]);
    },
  };
}

function rejected(action, message) {
  assert.throws(action, e => e instanceof ResponseError && e.code === LSPErrorCodes.RequestFailed && message.test(e.message));
}

test('RC4 aliases share references and rename their operands while preserving prefixes and whitespace', () => {
  const source = 'NOP\nGOTO L 10\nL010\nIF IN#1=ON LABEL\t10\nWHILE I1<3 L10\n; L10\nL100\nEND';
  const p = program('rc4', source);
  const jump = p.at('L 10', 3);
  assert.deepEqual(p.find(jump), ['L 10', 'L010', 'LABEL\t10', 'L10']);
  assert.deepEqual(p.find(p.at('L010'), false), ['L 10', 'LABEL\t10', 'L10']);
  const prep = p.prepare(p.at('L010', 1));
  assert.equal(prep.placeholder, '010');
  assert.equal(p.doc.getText(prep.range), '010');
  for (const name of ['20', 'L20']) {
    assert.equal(p.rename(jump, name), 'NOP\nGOTO L 20\nL20\nIF IN#1=ON LABEL\t20\nWHILE I1<3 L20\n; L10\nL100\nEND');
  }
  assert.equal(p.rename(jump, '10'), null);
});

test('RC4 supports named labels and preserves comments between keyword and operand', () => {
  const p = program('rc4', 'L10\nIF I1=1 L10\nGOTO LABEL 10');
  assert.equal(p.rename(p.at('L10'), 'ready'), 'L ready\nIF I1=1 L ready\nGOTO LABEL ready');
  const named = program('rc4', 'LABEL; keep ready\n ready\nGOTO L ready');
  assert.deepEqual(named.find(named.at('keep')), []);
  assert.equal(named.rename(named.at('L ready'), '_start2'), 'LABEL; keep ready\n _start2\nGOTO L _start2');
});

test('RC5 references and rename preserve quotes, UTF-16 positions, unrelated strings and job metadata', () => {
  const source = [
    '#JOB', 'LABEL "01"', '#INST', 'NOP', '! 🤖 GOTO "01"', 'SET S[1] "01"',
    'IF I[1] == 0 : GOTO "01"', 'LABEL "01"', 'LABEL "1"', 'END', '#PARAM', 'GOTO "01"',
  ].join('\r\n');
  const p = program('rc5', source);
  const jump = p.at(': GOTO "01"', 8);
  assert.deepEqual(p.find(jump), ['"01"', '"01"']);
  assert.deepEqual(p.find(jump, false), ['"01"']);
  const prep = p.prepare(jump);
  assert.equal(prep.placeholder, '01');
  assert.equal(p.doc.getText(prep.range), '01');
  assert.equal(p.rename(jump, '循环 🤖'), source.replace(': GOTO "01"\r\nLABEL "01"', ': GOTO "循环 🤖"\r\nLABEL "循环 🤖"'));
  for (const pos of [p.at('"01"'), p.at('GOTO "01"', 6), p.at('S[1]', 6), p.at('#PARAM', 14)]) {
    assert.deepEqual(p.find(pos), []);
    assert.equal(p.prepare(pos), null);
    assert.equal(p.rename(pos, 'new'), null);
  }
});

test('reject duplicate definitions, unresolved targets, collisions and syntax errors', () => {
  for (const [source, name, message] of [
    ['L10\nLABEL 010', '20', /duplicate/],
    ['GOTO L10', '20', /no matching/],
    ['L10\nL20', '020', /already/],
    ['L10\nGOTO L20', '20', /already/],
    ['L10\nLABEL L20', 'L20', /Ambiguous/],
    ['L10\nMOVJ', '20', /syntax/],
  ]) {
    const p = program('rc4', source);
    rejected(() => p.rename(p.at('L10'), name), message);
  }
  const p = program('rc5', 'NOP\nLABEL "a"\nLABEL "b"\nEND');
  rejected(() => p.rename(p.at('"a"'), 'b'), /already/);
});

test('invalid names, oversized results and changes to jump resolution never produce edits', () => {
  const legacy = program('rc4', 'L10');
  for (const name of ['', '0', 'L1000', '3.5', '1name', 'ab cd', 'a\nEND']) {
    rejected(() => legacy.rename(legacy.at('L10'), name), /RC4/);
  }
  const p = program('rc5', 'NOP\nLABEL "a"\nGOTO "a"\nEND');
  const pos = p.at('"a"');
  for (const name of ['', '  ', 'a"b', 'a\nb', 'a\0b']) rejected(() => p.rename(pos, name), /RC5/);
  rejected(() => p.rename(pos, 'x'.repeat(500_000)), /size limit/);
  rejected(() => p.rename(pos, 'b', {
    analyze: () => analyzer.analyze('NOP\nLABEL "b"\nGOTO "a"\nEND', 'rc5'),
  }), /jump targets/);
});
