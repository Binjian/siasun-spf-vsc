const assert = require('node:assert/strict');
const test = require('node:test');
const { createAnalyzer } = require('../out/analysis');
const { blockCompletion, registerBlockCompletion } = require('../out/blocks');

// | marks the start of the newline just inserted by the editor.
function plan(source, dialect = 'rc5', unit = '  ') {
  return blockCompletion(source.replace('|', ''), source.indexOf('|'), dialect, unit);
}

test('complete headers get an indented body and the dialect-specific closer', async t => {
  const analyzer = await createAnalyzer();
  t.after(() => analyzer.dispose());
  for (const [dialect, header, closer] of [
    ['rc4', 'IF THEN IN#1=ON', 'ENDIF'],
    ['rc4', 'IF THEN I1 <> 0', 'ENDIF'],
    ['rc5', 'IF DI[1] == 1', 'ENDIF'],
    ['rc5', 'IF PR[I[1]].x >= -0.5', 'ENDIF'],
    ['rc5', 'WHILE I[1] < 5 AND DI[2] == 1', 'ENDWHILE'],
    ['rc5', 'WHILE I [ 1 ] < 3', 'ENDWHILE'],
    ['rc5', 'WHILE 1', 'ENDWHILE'],
    ['rc5', 'FOR I[2]=3 I[2] >= 1 STEP -1', 'ENDFOR'],
  ]) {
    const completion = plan('NOP\n  ' + header + '|\n   \nEND', dialect);
    assert.deepEqual(completion, { text: '    \n  ' + closer, row: 0, column: 4 }, header);
    const filled = completion.text.replace('\n', (dialect === 'rc4' ? 'ADD I1 1' : 'PAUSE') + '\n');
    assert.deepEqual(analyzer.analyze('NOP\n  ' + header + '\n' + filled + '\nEND', dialect).issues, [], header);
  }
  const choice = plan('SWITCH S[1]|\r\n', 'rc5', '\t');
  assert.deepEqual(choice, { text: '\tDEFAULT\r\n\t\t\r\n\t\tBREAK\r\nENDSWITCH', row: 1, column: 2 });
  const filled = choice.text.replace('\t\t\r\n', '\t\tPAUSE\r\n');
  assert.deepEqual(analyzer.analyze('NOP\r\nSWITCH S[1]\r\n' + filled + '\r\nEND', 'rc5').issues, []);
});

test('skip inline jumps, unfinished headers, comments, nonempty next lines and other dialects', () => {
  for (const [dialect, headers] of [
    ['rc4', ['IF IN#1=ON L10', 'WHILE I1<3 L10', 'IF THEN', 'IF THEN I1=', 'IF THEN I1=1 L10', 'IF I[1] == 1']],
    ['rc5', ['IF I[1] == 1 : GOTO "go"', 'IF I[1] == 1 : PAUSE', 'IF I[1] ==', 'IF THEN I1=1', 'WHILE',
      'WHILE I[1] <', 'FOR I[1] = 1 STEP 1', 'SWITCH', 'ELSEIF I[1] == 1', 'ELSE', '! IF I[1] == 1',
      'IF I[1] == 1 // comment', 'LABEL "IF I[1] == 1"']],
  ]) {
    for (const header of headers) assert.equal(plan(header + '|\n', dialect), undefined, header);
  }
  assert.equal(plan('WHILE 1|\n  PAUSE'), undefined);
  assert.equal(plan('WHILE 1|\n' + ' '.repeat(1_000_000)), undefined);
});

test('skip headers in metadata and multiline strings, ignore fake terminators inside comments', () => {
  for (const source of [
    '#JOB\nWHILE 1|\n\n#INST\nNOP\nEND',
    '#JOB\nWHILE 1|\n',
    '#INST\nNOP\nEND\n#PARAM\nWHILE 1|\n',
    'NOP\nSET S[1] "begin\nWHILE 1|\n\nend"\nEND',
  ]) assert.equal(plan(source), undefined, source);
  const job = '#JOB\nNAME = "\n#INST\nNOP\nWHILE 1|\n\n// ENDWHILE\nEND\n#PARAM\nENDWHILE';
  assert.equal(plan(job).text, '  \nENDWHILE');
});

test('avoid existing bodies, branches and closers, including nested and unindented blocks', () => {
  for (const tail of ['ENDIF', '  PAUSE', 'ELSE\nPAUSE\nENDIF', 'IF I[2] == 1\nPAUSE\nENDIF\nENDIF',
    'IF I[2] == 1 : GOTO "end"\nENDIF']) {
    assert.equal(plan('IF I[1] == 1|\n\n' + tail), undefined, tail);
  }
  assert.equal(plan('SWITCH I[1]|\n\nDEFAULT\nBREAK\nENDSWITCH'), undefined);
  assert.equal(plan('IF THEN I1=1|\n\nADD I1 1\nENDIF', 'rc4'), undefined);
  assert.equal(plan('IF THEN I1=1|\n\n  L10', 'rc4'), undefined);
  assert.equal(plan('WHILE 1\n  WHILE I[1] > 0|\n\nENDWHILE\nENDWHILE'), undefined);
  assert.equal(plan('WHILE 1\n  WHILE I[1] > 0|\n\nENDWHILE').text, '    \n  ENDWHILE');
  assert.equal(plan('WHILE 1|\n\nWHILE I[1] > 0\nENDWHILE').text, '  \nENDWHILE');
});

test('listen only for a single Enter in the active SPF editor and join its undo step', async () => {
  const header = 'IF I[1] == 1';
  const doc = {
    version: 1, languageId: 'siasun-spf', getText: () => header + '\n    ',
    lineAt: line => ({ text: line ? '    ' : header, range: line }),
  };
  const edits = [];
  const active = { line: 0, character: header.length };
  const editor = {
    document: doc, selection: { isEmpty: true, active }, selections: [{}],
    options: { tabSize: 4, indentSize: 2, insertSpaces: true },
    edit(builder, options) {
      builder({ replace: (range, text) => edits.push({ range, text, options }) });
      doc.version++;
      return true;
    },
  };
  let listener, enabled = true;
  const vscode = {
    workspace: {
      onDidChangeTextDocument(fn) { listener = fn; },
      getConfiguration: () => ({ get: key => key === 'autoCloseBlocks' && enabled }),
    },
    window: { activeTextEditor: editor },
    Selection: class { constructor(line, character) { this.line = line; this.character = character; } },
  };
  registerBlockCompletion(vscode, { subscriptions: [] }, () => 'rc5');
  const enter = { range: { start: { ...active } }, rangeLength: 0, rangeOffset: header.length, text: '\n    ' };
  const send = (change = enter, reason) => listener({ document: doc, reason, contentChanges: [change] });
  await send(enter, 1);
  await send(enter, 2);
  await send({ ...enter, text: '\n    \nENDIF' });
  await send({ ...enter, rangeLength: 1 });
  active.character = 0;
  await send();
  active.character = header.length;
  editor.selections.push({});
  await send();
  editor.selections.pop();
  doc.languageId = 'plaintext';
  await send();
  doc.languageId = 'siasun-spf';
  enabled = false;
  await send();
  enabled = true;
  assert.deepEqual(edits, []);
  await send();
  assert.deepEqual(edits, [{ range: 1, text: '  \nENDIF', options: { undoStopBefore: false, undoStopAfter: true } }]);
  assert.deepEqual({ ...editor.selection }, { line: 1, character: 2 });
});
