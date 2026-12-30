const assert = require('node:assert/strict');
const test = require('node:test');
const { TextDocument } = require('vscode-languageserver-textdocument');
const { createAnalyzer } = require('../out/analysis');
const { snippetExample } = require('../out/catalog');
const { SpfDocument } = require('../out/service');
const { plusCatalog, plusId } = require('../out/plus');
const { runEditorTool } = require('../out/editorTools');

let analyzer;
test.before(async () => { analyzer = await createAnalyzer(); });
test.after(() => analyzer.dispose());

function editor(text, dialect, language = 'siasun-spf') {
  const doc = TextDocument.create('file:///jobs/test.spf', language, 3, text);
  const service = new SpfDocument(doc, dialect, analyzer);
  return { doc, service, at: (token, delta = 0) => {
    const index = text.indexOf(token);
    assert.notEqual(index, -1);
    return doc.positionAt(index + delta);
  } };
}

for (const dialect of ['rc4', 'rc5']) {
  const legacy = dialect === 'rc4';
  const motion = legacy ? 'MOVL P01 VL=10 ACC=40 CNT=0' : 'MOVL P [ 1 ] V=10 ACC=40 CNT=0';
  const call = legacy ? 'CALL pick' : 'CALL pick.spf';
  const header = '\uFEFF#JOB\r\nCOMMENT = 工位 🤖 P1\r\n#INFO\r\nAXISNUM=2\r\n#EXTPARAM\r\n#INST\r\nNOP\r\n';
  const table = '\r\nEND\r\n#PARAM\r\nP1 = 10.123 20 ; P1\r\n';
  const source = header + motion + '\r\n' + call + table;

  test(dialect + ' indexes full-source UTF-16 position spans, calls and safe digit-only edits', () => {
    const { doc, service, at } = editor(source, dialect);
    assert.deepEqual(service.diagnostics(), []);
    const pos = at(motion, 5);
    assert.deepEqual(service.definitions(pos)[0].range.start, at('P1 ='));
    assert.equal(service.jobAt(at('CALL ', 5)), call.slice(5));
    assert.equal(service.references(pos, true).length, 2);
    assert.equal(service.references(at('P1 ='), false).length, 1);
    assert.equal(service.definitions(at('P1\r\n#INFO')).length, 0);
    assert.equal(service.symbols()[0].name, 'P1');
    assert.match(service.hover(pos).contents.value, /10\.123 20/);
    assert.equal(service.prepareRename(pos).placeholder, legacy ? '01' : '1');
    const edit = service.rename(pos, '12', true).documentChanges[0];
    assert.equal(edit.textDocument.version, 3);
    assert.equal(TextDocument.applyEdits(doc, edit.edits),
      source.replace(legacy ? 'P01' : 'P [ 1 ]', legacy ? 'P12' : 'P [ 12 ]').replace('P1 =', 'P12 ='));
    assert.throws(() => service.rename(pos, 'PR2', true), /same position bank/);
  });

  test(dialect + ' warns about missing, unused and duplicate points and axis counts', () => {
    const { service } = editor(source.replace('P1 =', 'P2 =') + 'P3=1\r\nP3=2', dialect);
    const messages = service.diagnostics().map(d => d.message).join('\n');
    for (const pattern of [/No taught position/, /Unused/, /Duplicate/, /AXISNUM/]) assert.match(messages, pattern);
  });

  test(dialect + ' uses taught points from the parameter section for motion completion', () => {
    const { service, at } = editor(header + 'MOVL ' + table.replace('P1 =', 'P17 ='), dialect);
    const items = service.completions(at('MOVL ', 5), true);
    assert.ok(items.some(item => item.label === (legacy ? 'P17' : 'P[17]')));
  });

  test(dialect + ' keeps the new native forms separate and rejects SPF+ in native documents', () => {
    const extra = legacy ? 'AND B1 B2\nOR B1 B2\nNOT B1 B2\nARCC P1 VC=20 ACC=50 CNT=0'
      : 'SETP P[1] CFG FUT\nSETP P[1] TN 1 -1\nSETP PR[1] FRAME ET 1\nMLRPMON RPM[1]\nMLRPMOFF';
    const text = 'NOP\n' + extra + '\nEND';
    assert.deepEqual(analyzer.analyze(text, dialect).issues, []);
    assert.ok(analyzer.analyze(text, legacy ? 'rc5' : 'rc4').issues.length);
    assert.ok(analyzer.analyze('NOP\nALIAS count = I[1]\ncount += 1\nEND', dialect).issues.length);
  });
}

test('rename refuses indirect position references and references already using the target', () => {
  for (const operand of ['P[I[2]]', 'P[2]']) {
    const { at, service } = editor('#INST\nNOP\nSET P[1] ' + operand + '\nEND\n#PARAM\nP1=0', 'rc5');
    assert.throws(() => service.rename(at('P[1]'), '2', false), /indirect|already/);
  }
});

const plus = [
  'ALIAS count = I[1]', 'CONST BATCH = 3', 'PROC bump(dst, n)', '  dst += n', 'ENDPROC',
  'REPEAT BATCH', '  CALL bump(count, 2)', 'ENDREPEAT',
].join('\n');

test('SPF+ finds local parameters, procedure definitions and aliases without rewriting the file', () => {
  const { service, at } = editor(plus, 'rc4', plusId);
  assert.deepEqual(service.diagnostics(), []);
  assert.deepEqual(service.definitions(at('CALL bump', 5))[0].range.start, at('PROC bump', 5));
  assert.deepEqual(service.definitions(at('dst +='))[0].range.start, at('dst,'));
  assert.equal(service.references(at('count ='), true).length, 2);
  assert.match(service.hover(at('count,')).contents.value, /I\[1\]/);
  assert.ok(service.symbols().some(s => s.name === 'bump'));
  assert.ok(service.completions(at('CALL bump', 5), true).some(i => i.label === 'bump'));
  assert.deepEqual(service.format({ tabSize: 4, insertSpaces: true }), []);
  assert.deepEqual(service.diagnostics(), []);
});

test('SPF+ diagnostics and snippets use the independent authoring grammar', () => {
  for (const [source, expected] of [
    ['IF TRUE\nI1+=1', /SPF\+|Expected/], ['RETURN', /procedure/], ['BREAK', /loop/],
    ['CONST x=1\nCONST x=2', /Duplicate/], ['v=3', /Unknown/], [plus.replace('count, 2', 'count'), /arguments/],
  ]) {
    const issues = editor(source, 'rc5', plusId).service.diagnostics();
    assert.ok(issues.some(i => expected.test(i.message)), JSON.stringify(issues));
    assert.ok(issues.every(i => i.source === 'SIASUN SPF+'));
  }
  for (const item of plusCatalog) assert.deepEqual(
    analyzer.analyzePlus(snippetExample(item.snippet)).issues.filter(i => i.kind === 'syntax'), [], item.label);
  assert.deepEqual(analyzer.analyzePlus('GOTO "done"\nLABEL "done"').issues, []);
});

test('profile aliases participate in SPF+ completion and checking without leaking across documents', () => {
  const text = 'counter += 1';
  const doc = TextDocument.create('file:///counter.spfplus', plusId, 1, text);
  const service = new SpfDocument(doc, 'rc5', analyzer, new Set(['counter']));
  assert.deepEqual(service.diagnostics(), []);
  assert.match(service.hover(doc.positionAt(0)).contents.value, /profile alias/);
  assert.ok(service.completions(doc.positionAt(0), true).some(item => item.label === 'counter'));
  assert.match(new SpfDocument(doc, 'rc5', analyzer).diagnostics()[0].message, /Unknown/);
});

const python = process.env.SPF_TEST_PYTHON;
for (const dialect of ['rc4', 'rc5']) {
  test(dialect + ' local bridge compiles linked jobs with explicit scratch only', { skip: !python }, async () => {
    const input = { mode: 'compile', dialect, source: plus };
    assert.match((await runEditorTool(python, input)).error, /scratch/);
    const result = await runEditorTool(python, { ...input, scratch: [80] });
    assert.deepEqual(result.scratch, [80]);
    assert.match(result.main, /CALL bump_1/);
    assert.match(result.jobs.bump_1, /RET\nEND$/);
    for (const body of [result.main, ...Object.values(result.jobs)]) assert.deepEqual(analyzer.analyze(body, dialect).issues, []);
  });

  test(dialect + ' profile diagnostics map UTF-8 through a non-ASCII envelope to UTF-16', { skip: !python }, async () => {
    const reg = dialect === 'rc4' ? 'I7' : 'I[7]';
    const body = dialect === 'rc4' ? 'SET I7 1' : 'I[7] = 1';
    const source = '#JOB\r\nCOMMENT=🤖 工位\r\n#INST\r\nNOP\r\n' + body + '\r\nEND\r\n#PARAM\r\n';
    const result = await runEditorTool(python, { mode: 'check', source, dialect, profile: { register_bounds: { I: [1, 5] } } });
    const issue = result.diagnostics.find(d => d.code === 'register_bounds');
    assert.equal(source.slice(issue.start, issue.end), reg);
  });
}
