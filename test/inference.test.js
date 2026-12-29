const assert = require('node:assert/strict');
const test = require('node:test');
const { createAnalyzer } = require('../out/analysis');
const { inferDialect } = require('../out/inference');

let analyzer;
test.before(async () => { analyzer = await createAnalyzer(); });
test.after(() => analyzer.dispose());

test('infer complete programs and fragments from either grammar, independent of label warnings', () => {
  for (const [dialect, lines] of [
    ['rc4', ['MOVJ P1 VJ=20 ACC=50 CNT=0', 'SET I1 0', 'GOTO L10', 'OUT OT#1=ON', 'ARCON #1 #2']],
    ['rc5', ['MOVL PR[I[1]] V=20 ACC=50 FINE', 'I [ 1 ]=0', 'GOTO "L10"', 'OUT DO[1] 1', 'ARCON [1] [2]']],
  ]) {
    for (const line of lines) {
      assert.equal(analyzer.infer(line), dialect, line);
      assert.equal(analyzer.infer('NOP\r\n  ' + line + '\r\nEND\r\n'), dialect, line);
    }
  }
});

test('neither wrappers nor syntax accepted by both grammars select a dialect', () => {
  for (const text of [
    '', 'NOP', 'END', 'NOP\n\nEND', 'NOP\nRET', 'DELAY T=1\nEND', 'CALL job',
    'NOP\n// SET I1 1\n; MOVJ P1 VJ=20\n! GOTO "ready"\nEND',
    'STUDJ P1 VJ=20 ACC=100 CNT=0 INTERLOCK=1 GUN=1 PROGNo=3',
    'ordinary text mentioning SET I1 0 and P1', '#JOB\nSET I1 0', '#INST\n#PARAM\nI[1]=0',
    'SET I1 0' + ' '.repeat(1_000_000),
  ]) assert.equal(analyzer.infer(text), undefined, text.slice(0, 100));
});

test('ignore job metadata, multiline string contents and comments even in unfinished code', () => {
  const source = [
    '#JOB', 'COMMENT = MOVJ P1 VJ=20 "', '#INST', 'NOP', 'SET S[1] "first', '#PARAM', 'SET I1 0',
    'last"', '// OUT OT#1=ON', 'I[1]=', 'END', '#PARAM', 'GOTO L1',
  ].join('\r\n');
  assert.equal(analyzer.infer(source), 'rc5');
  assert.equal(analyzer.infer('SET Str1 "first\nSET I[1] 0\nlast"\nMOVL P3 VL = 20 ; I[1] = 1'), 'rc4');
});

test('incomplete programs need consistent instruction cues', () => {
  assert.equal(analyzer.infer('NOP\nIF THEN I2=1\nADD I2 1'), 'rc4');
  assert.equal(analyzer.infer('MOVJ P1 VJ ='), 'rc4');
  assert.equal(analyzer.infer('WAIT DI[2] ='), 'rc5');
  assert.equal(analyzer.infer('NOP\nSET I1 0\nOUT DO[2] 1\nEND'), undefined);
  assert.equal(analyzer.infer('MOVJ P[1] VJ=20 ACC=50 CNT=0'), undefined);
  assert.equal(analyzer.infer('GOTO L10\nI[1]=1'), undefined);
  assert.equal(analyzer.infer('SET Str1 "ready"\nPAUSE'), undefined);
});

test('a timed-out parse is not evidence for the other dialect', () => {
  const text = 'SET I1 0';
  let deleted = false;
  const parse = (_, dialect) => dialect === 'rc5' ? null : {
    rootNode: { hasError: false }, delete() { deleted = true; },
  };
  assert.equal(inferDialect(text, { start: 0, end: text.length }, [], parse), undefined);
  assert.ok(deleted);
});
