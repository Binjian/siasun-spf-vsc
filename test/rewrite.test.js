const assert = require('node:assert/strict');
const test = require('node:test');
const { createAnalyzer } = require('../out/analysis');

let analyzer;
test.before(async () => { analyzer = await createAnalyzer(); });
test.after(() => analyzer.dispose());
const options = { tabSize: 2, insertSpaces: true };

function convert(source, from, expected) {
  const edits = analyzer.rewrite(source, from, options);
  assert.equal(edits?.length, 1, source);
  const [{ start, end, newText }] = edits;
  const result = source.slice(0, start) + newText + source.slice(end);
  assert.equal(result, expected);
  const target = from === 'rc4' ? 'rc5' : 'rc4';
  assert.deepEqual(analyzer.analyze(result, target).issues, []);
  assert.deepEqual(analyzer.format(result, target, options), []);
}

test('convert common motion, frame and digital I/O instructions in both directions', () => {
  const legacy = [
    'NOP', 'TF #1', 'UF #2', 'WAIT IN#1=ON T=-1', 'MOVJ P1 VJ=20 ACC=50 CNT=0',
    'OUT OT#1=ON', 'DELAY T=0.25', 'MOVL PR2 VL=R3 ACC=50 CNT=4', 'OUT OT#1=OFF', 'END',
  ].join('\n');
  const modern = [
    'NOP', 'SETFRAME TF 1', 'SETFRAME UF 2', 'WAIT DI[1] = 1 T = -1', 'MOVJ P[1] V = 20 ACC = 50 FINE',
    'OUT DO[1] 1', 'DELAY T = 0.25', 'MOVL PR[2] V = R[3] ACC = 50 CNT = 4', 'OUT DO[1] 0', 'END',
  ].join('\n');
  convert(legacy, 'rc4', modern);
  convert(modern, 'rc5', legacy);
});

test('convert counter fragments, normalized label aliases, forward jumps and conditions', () => {
  convert('SET I1=0\nL010\nADD I1 1\nIF I1<3 LABEL 10\nGOTO L 10', 'rc4',
    'NOP\nI[1] = 0\nLABEL "L10"\n  I[1] = I[1] + 1\n  IF I[1] < 3 : GOTO "L10"\n  GOTO "L10"\nEND');
  convert('NOP\nGOTO "count"\nLABEL "L1"\nLABEL "count"\nI [1]=I[1]+1\nIF I[1] != 3 : GOTO "count"\nEND',
    'rc5', 'NOP\nGOTO L2\nL1\nL2\nADD I1 1\nIF I1<>3 L2\nEND');
  convert('NOP\nSET I1 IN#2\nIF THEN IN#1=OFF\nSUB I1 1\nELSE\nSET I1 R1\nENDIF\nEND', 'rc4',
    'NOP\nIN I[1] = DI[2]\nIF DI[1] == 0\n  I[1] = I[1] - 1\nELSE\n  I[1] = R[1]\nENDIF\nEND');
});

test('leave job data, CRLF, comments and multiline string contents intact', () => {
  const header = '#JOB\r\nCOMMENT = "I[2] 🤖\r\n#INST\r\n';
  const footer = '\r\n#PARAM\r\nP1 = 42\r\n';
  const literal = '"hello  🤖\r\n#PARAM\r\n// L1  IN#1=ON"';
  const legacy = header + 'NOP\r\n// MOVJ P1 VJ=20\r\nSET Str1 ' + literal + '\r\nEND' + footer;
  const modern = legacy.replace('Str1', 'S[1]');
  convert(legacy, 'rc4', modern);
  convert(modern, 'rc5', legacy);
  convert('; pre\nNOP\nSET I1 1 ; I1  stays\nEND\n// tail', 'rc4',
    'NOP\n// pre\n// I1  stays\nI[1] = 1\n// tail\nEND');
  convert('NOP\n! OUT DO[1] 1\nI[2]=0\nEND', 'rc5', 'NOP\n// OUT DO[1] 1\nSET I2 0\nEND');
});

test('reject unsafe or incomplete conversions as a whole', () => {
  for (const [dialect, lines] of [
    ['rc4', [
      'SET I1 0\nMOVC P1 P2 VC=50 ACC=50 CNT=0', 'MOVJ P1 VL=20 ACC=50 CNT=0',
      'MOVJ P1 VJ=ON ACC=50 CNT=0', 'ADD I1 ON', 'WAIT IN#2=ON T=OFF',
      'L10 OUT OT#1=ON', 'SET I1 0 L10', 'GOTO L10 OUT OT#1=ON\nL10', 'LABEL\nRET',
      'SET I1 0\nGOTO L2', 'L10\nLABEL 10', 'MOVJ P1 VJ=20', 'ADD I1 I2 I3', 'SET I1',
    ]],
    ['rc5', [
      'I[1]=0\nPAUSE', 'MOVL PR[I[2]] V = 1 ACC = 2 FINE', 'I[1] = I[1] + 2 * 3',
      'IF I[1] == 0\nIF I[2] == 1\nOUT DO[1] 1\nENDIF\nENDIF', 'SET I[2] 1\nGOTO "missing"',
    ]],
  ]) {
    for (const code of lines) assert.equal(analyzer.rewrite('NOP\n' + code + '\nEND', dialect, options), undefined, code);
  }
  assert.equal(analyzer.rewrite('NOP\nEND' + ' '.repeat(1_000_000), 'rc4', options), undefined);
  assert.equal(analyzer.rewrite('#JOB\nSET I1 2', 'rc4', options), undefined);
  assert.deepEqual(analyzer.rewrite('NOP\nEND', 'rc5', options), []);
});
