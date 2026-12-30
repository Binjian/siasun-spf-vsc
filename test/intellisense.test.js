const assert = require('node:assert/strict');
const test = require('node:test');
const { TextDocument } = require('vscode-languageserver-textdocument');
const { InsertTextFormat } = require('vscode-languageserver/node');
const { createAnalyzer } = require('../out/analysis');
const { operandCompletions, signatureHelp } = require('../out/intellisense');

let analyzer;
test.before(async () => { analyzer = await createAnalyzer(); });
test.after(() => analyzer.dispose());

function at(source, dialect = 'rc5', jobs = [], snippets = true) {
  const offset = source.indexOf('|');
  assert.notEqual(offset, -1);
  const text = source.replace('|', '');
  const args = [text, offset, dialect, analyzer.analyze(text, dialect)];
  const items = operandCompletions(...args, jobs, snippets);
  return {
    labels: items.map(item => item.label), items, help: signatureHelp(...args),
    apply(label) {
      const doc = TextDocument.create('untitled:test', 'siasun-spf', 1, text);
      const item = items.find(item => item.label === label);
      assert.ok(item, 'Missing completion for ' + label);
      return TextDocument.applyEdits(doc, [item.textEdit]);
    },
  };
}

test('targets include local references, without suggesting examples in job data, strings or comments', () => {
  const source = [
    '#JOB', 'P[42]', '#INST', 'NOP', '! P[20]', '// PR[10]', 'SET S[1] "PR[12]"',
    'MOVJ PR [ I [ 3 ] ] V=1 ACC=1 FINE', '  MOVL P[|]', 'MOVJ P[7] V=1 ACC=1 FINE', 'END', '#PARAM', 'P[100]',
  ].join('\r\n');
  const targets = at(source.replace('P[|]', '|')).labels;
  assert.deepEqual(targets, ['PR[I[3]]', 'P[7]', 'P[]', 'PR[]']);
  assert.equal(at(source).apply('P[7]'), source.replace('P[|]', 'P[7]'));
  assert.equal(at(source.replace('P[|]', 'P [ | ]')).apply('P[7]'), source.replace('P[|]', 'P[7]'));
  assert.deepEqual(at('MOVL PR9 VL=10 ; P3\nMOVJ |', 'rc4').labels, ['PR9', 'P', 'PR']);
  assert.equal(at('MOVJ |').apply('PR[]'), 'MOVJ PR[$1]');
  const plain = at('MOVJ |', 'rc5', [], false);
  assert.equal(plain.apply('P[]'), 'MOVJ P[]');
  assert.equal(plain.items[0].insertTextFormat, InsertTextFormat.PlainText);
});

test('motion signatures follow the active operand and distinguish compact and spaced assignments', () => {
  for (const [line, index, labels] of [
    ['MOVJ |', 0, ['P[]', 'PR[]']], ['MOVJ P[1] |', 1, ['V']], ['MOVJ P[1] V |', 1, ['V']],
    ['MOVL PR [ I [ 2 ] ] V=R[2] |', 2, ['ACC']], ['MOVJ P[1] V = 20 ACC = |', 2, []],
    ['MOVL P[1] V=20 ACC=50 |', 3, ['FINE', 'CNT']],
  ]) {
    const { help, labels: actual } = at(line);
    assert.equal(help.activeParameter, index, line);
    assert.match(help.signatures[0].label, /V = speed.*ACC.*FINE.*CNT/);
    assert.deepEqual(actual, labels, line);
  }
  assert.equal(at('MOVJ P[2] V |').apply('V'), 'MOVJ P[2] V = ');
  assert.equal(at('MOVJ P[2] V=1 AC|C = 5 FINE').apply('ACC'), 'MOVJ P[2] V=1 ACC = 5 FINE');
  assert.equal(at('MOVJ P1 |', 'rc4').apply('VJ'), 'MOVJ P1 VJ=');
  assert.deepEqual(at('MOVL PR1 |', 'rc4').labels, ['VL']);
  assert.deepEqual(at('MOVC P1 P2 |', 'rc4').labels, ['VC']);
  assert.deepEqual(at('MOVL P1 VL=20 ACC=50 |', 'rc4').labels, ['CNT']);
  assert.equal(at('MOVS |', 'rc4').help, null);
});

test('port, timing and frame operands respect the current controller and position', () => {
  const out = at('OUT DO[8] 0\nWAIT DI[1] = 1 T=1\nIF I[1] == 1 : OUT D|');
  assert.deepEqual(out.labels, ['DO[8]', 'DO[]']);
  assert.equal(out.help.activeParameter, 0);
  assert.deepEqual(at('OUT DO[8] 1 |').labels, ['T', 'DIS']);
  assert.deepEqual(at('WAIT DI[2] = 1 |').labels, ['T']);
  assert.deepEqual(at('OUT OT#5=OFF\nOUT OT|', 'rc4').labels, ['OT#5', 'OT#']);
  assert.deepEqual(at('OUT OT#5=|', 'rc4').labels, ['ON', 'OFF']);
  assert.equal(at('OUT OT#5=O|', 'rc4').apply('OFF'), 'OUT OT#5=OFF');
  assert.deepEqual(at('SETFRAME |').labels, ['TF', 'UF', 'ET']);
  assert.deepEqual(at('SETFRAME TF 2\nSETFRAME ET 3\nSETFRAME ET |').labels, ['3']);
  assert.deepEqual(at('TF #2\nUF #5\nTF |', 'rc4').labels, ['#2', '#']);
  assert.equal(at('SETFRAME |', 'rc4').help, null);
  assert.deepEqual(at('SET S[2] |').labels, ['S[2]', 'S[]']);
  assert.deepEqual(at('ADD I2 |', 'rc4').labels, ['I2', 'I', 'R', 'B']);
  assert.deepEqual(at('FOR I[1] = 1 I[1] <= 3 |').labels, ['STEP']);
  assert.deepEqual(at('DELAY T=|', 'rc4').labels, []);
});

test('GOTO finds forward and backward definitions, deduplicates and replaces partial quoted targets', () => {
  const program = 'NOP\nLABEL "a🤖"\n// LABEL "absent"\nIF I[1] == 1 : GOTO "a|"\nLABEL "after"\nEND';
  const jump = at(program);
  assert.deepEqual(jump.labels, ['"a🤖"', '"after"']);
  assert.equal(jump.apply('"a🤖"'), program.replace('"a|"', '"a🤖"'));
  assert.equal(at('NOP\nLABEL "first"\nGOTO "f|').apply('"first"'), 'NOP\nLABEL "first"\nGOTO "first"');
  assert.equal(at('NOP\nLABEL "first"\nGOTO fi|').apply('"first"'), 'NOP\nLABEL "first"\nGOTO "first"');
  assert.deepEqual(at('LABEL "forward"\nGOTO |').labels, ['"forward"']);
  assert.deepEqual(at('NOP\nGOTO |\nL010\nL10\nLABEL work\nEND', 'rc4').labels, ['L10', 'LABEL work']);
  assert.equal(at('L10\nGOTO L|', 'rc4').apply('L10'), 'L10\nGOTO L10');
  assert.equal(at('L10\nGOTO LABEL 1|', 'rc4').apply('LABEL 10'), 'L10\nGOTO LABEL 10');
});

test('CALL offers only representable workspace names and replaces an entire file name', () => {
  const jobs = ['load.spf', 'load.spf', 'load.txt', 'unload.SPF', '1.spf', 'a/b.spf', 'invalid name.txt'];
  assert.deepEqual(at('CALL |', 'rc5', jobs).labels, ['load.spf', 'load.txt', 'unload.SPF', '1.spf']);
  assert.equal(at('CALL load.s|pf', 'rc5', jobs).apply('load.spf'), 'CALL load.spf');
  assert.deepEqual(at('CALL |', 'rc4', jobs).labels, ['load', 'unload']);
});

test('replacing complete operands from the middle preserves parseable programs', () => {
  for (const [dialect, line, choice, expected] of [
    ['rc5', 'MOVJ P[| 7 ] V=1 ACC=2 FINE', 'P[7]', 'MOVJ P[7] V=1 ACC=2 FINE'],
    ['rc5', 'MOVJ P[|I [ 3 ] ] V=1 ACC=2 FINE', 'P[I[3]]', 'MOVJ P[I[3]] V=1 ACC=2 FINE'],
    ['rc5', 'LABEL "hi"\nGOTO | "hi"', '"hi"', 'LABEL "hi"\nGOTO "hi"'],
    ['rc4', 'L10\nGOTO |LABEL 10', 'L10', 'L10\nGOTO L10'],
    ['rc4', 'L10\nGOTO |L 10', 'L10', 'L10\nGOTO L10'],
    ['rc4', 'MOVJ P1|.5 VJ=20 ACC=40 CNT=0', 'P1.5', 'MOVJ P1.5 VJ=20 ACC=40 CNT=0'],
  ]) {
    const program = 'NOP\n' + line + '\nEND';
    assert.deepEqual(analyzer.analyze(program.replace('|', ''), dialect).issues, [], line);
    const changed = at(program, dialect).apply(choice);
    assert.equal(changed, 'NOP\n' + expected + '\nEND');
    assert.deepEqual(analyzer.analyze(changed, dialect).issues, [], line);
  }
});

test('avoid overwriting strings, duplicating separators or leaving broken assignments', () => {
  for (const line of ['WAIT DI[1] |= 1 T=1', 'SET S[1] |"keep this"', 'WAIT DI[1] = 1 T = |-1']) {
    assert.deepEqual(at(line).labels, [], line);
  }
  assert.deepEqual(at('OUT OT#1 |=ON', 'rc4').labels, []);
  assert.deepEqual(at('MOVJ P[1] V=1 ACC=2 |CNT=4').labels, ['CNT']);
  assert.deepEqual(at('SET P [ 1 ] |').labels, ['P[1]', 'P[]', 'PR[]']);
  assert.deepEqual(at('IF I[1] == |1').labels, ['I[1]', 'I[]', 'R[]', 'B[]', 'H[]']);
  assert.ok(!at('IF THEN |I1=1', 'rc4').labels.includes('THEN'));
  assert.ok(!at('MOVJ P1|.5 VJ=20 ACC=40 CNT=0', 'rc4').labels.includes('P1'));
  assert.ok(!at('LABEL 10.25\nGOTO |', 'rc4').labels.includes('L10'));
});

test('every offered edit at each cursor position in valid instructions parses after filling indices', () => {
  for (const [dialect, lines] of [
    ['rc4', ['L10', 'IF I1=1 L10', 'IF THEN I1>1', 'TF # 3', 'OUT OT#2=OFF', 'ENDIF', 'GOTO LABEL 10']],
    ['rc5', ['SET S[1] "keep this"', 'SET I[1] 0', 'SET P [ 1 ] PR[2]', 'SETFRAME UF I[2]',
      'MOVJ P[ I [ 1 ] ] V=1 ACC=2 FINE', 'WAIT DI[3] = 1 T = -1', 'IF I[1] == 1 : OUT DO[1] 0']],
  ]) {
    const text = ['NOP', ...lines, 'END'].join('\n');
    const doc = TextDocument.create('untitled:test', 'siasun-spf', 1, text);
    const analysis = analyzer.analyze(text, dialect);
    assert.deepEqual(analysis.issues, []);
    for (let offset = 0; offset <= text.length; offset++) {
      for (const item of operandCompletions(text, offset, dialect, analysis, [])) {
        const edit = { ...item.textEdit, newText: item.textEdit.newText.replace('$1', '8') };
        const result = TextDocument.applyEdits(doc, [edit]);
        assert.deepEqual(analyzer.analyze(result, dialect).issues, [], result);
      }
    }
  }
});

test('no operand suggestions or signature help in comments, non-jump strings or metadata', () => {
  for (const source of [
    'MOVL P[3] // MOVJ |', 'MOVJ P[1] ; |', 'SET S[1] "GOTO |"', 'SET S[1] "first\nMOVL |\nlast"',
    '#JOB\nOUT |\n#INST\nNOP\nEND', '#INST\nNOP\nEND\n#PARAM\nMOVJ |', '#JOB\nMOVJ |',
    'NOP\nLABEL "start"\nSET S[1] "first\nGOTO |"\nEND',
  ]) {
    const { labels, help } = at(source);
    assert.deepEqual(labels, [], source);
    assert.equal(help, null, source);
  }
});
