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

function expectFailure(source, from, reason, selected) {
  const plan = analyzer.planRewrite(source, from, options);
  assert.match(plan.error, reason);
  assert.ok(!('edits' in plan), 'a failed plan must not include partial edits');
  assert.ok(0 <= plan.start && plan.start <= plan.end && plan.end <= source.length);
  assert.equal(source.slice(plan.start, plan.end), selected);
  assert.equal(analyzer.rewrite(source, from, options), undefined);
}

test('conversion failures identify the original instruction and the blocking operand or syntax', () => {
  const head = '#JOB\r\nNAME = 🤖\r\n#INST\r\nNOP\r\nSET I1 2\r\n  ';
  const tail = '\r\nEND\r\n#PARAM\r\nP1 = 0\r\n';
  const move = 'MOVC P1 P2 VC=50 ACC=50 CNT=0';
  expectFailure(head + move + '  ; note' + tail, 'rc4', /Line 6 \(MOVC\).*two points/, move);
  expectFailure(head + 'MOVJ P1 BAD' + tail, 'rc4', /Line 6 \(MOVJ\).*RC4 target/, 'BAD');
  expectFailure(head + 'GOTO L2' + tail, 'rc4', /Line 6 \(GOTO\).*No matching label/, 'L2');
  expectFailure('NOP\nL1\nLABEL 01\nEND', 'rc4', /Line 3 .*Duplicate label/, 'LABEL 01');
  expectFailure('NOP\nIF I[1] == 0\n  IF I[2] == 1\nOUT DO[1] 1\nENDIF\nENDIF\nEND', 'rc5',
    /Line 3 \(IF\).*cannot nest/, 'IF I[2] == 1');
  expectFailure('NOP\nI[1]=2\nPAUSE\nEND', 'rc5', /Line 3 \(PAUSE\).*RC4/, 'PAUSE');
});

test('target validation points to source offsets after inserting NOP, moving comments and changing line lengths', () => {
  const source = '#JOB\r\nNAME = 🤖\r\n#INST\r\nSET Str1 "🤖\r\ntext"\r\n  ADD I1 ON ; note\r\n#PARAM\r\n';
  expectFailure(source, 'rc4', /Line 6 \(ADD\).*RC5 validation/, 'ADD I1 ON');
  expectFailure('NOP\nL1\nLABEL L1\nEND', 'rc4', /Line 3 .*RC5 validation.*Duplicate label/, 'LABEL L1');
});

test('report missing sections, input and output limits, and exhausted RC4 labels', () => {
  expectFailure('', 'rc4', /empty/, '');
  expectFailure('#JOB\nSET I1 2', 'rc4', /no #INST/, '#JOB\n');
  expectFailure('NOP\nEND' + ' '.repeat(1_000_000), 'rc5', /one million/, 'N');
  const fragment = '#INST\nSET I1 0\n#PARAM\n';
  expectFailure(fragment.padEnd(1_000_000), 'rc4', /would exceed.*one million/, '');
  const labels = Array.from({ length: 1000 }, (_, i) => 'LABEL "target' + i + '"');
  expectFailure(['NOP', ...labels, 'END'].join('\n'), 'rc5', /Line 1001 .*999 numeric labels/, '"target999"');
});

test('warn once per lossy mapping and keep ordinary assignments and stable labels quiet', () => {
  const source = [
    'NOP', 'LABEL "start"', 'MOVJ P[1] V = 20 ACC = 50 FINE', 'MOVL P[2] V = 50 ACC = 50 FINE',
    'GOTO "start"', 'END',
  ].join('\n');
  const plan = analyzer.planRewrite(source, 'rc5', options);
  assert.deepEqual(plan.edits, analyzer.rewrite(source, 'rc5', options));
  assert.equal(plan.warnings.length, 2);
  assert.ok(plan.warnings.some(w => /renamed labels/.test(w)));
  assert.ok(plan.warnings.some(w => /FINE.*CNT=0/.test(w)));
  const reverse = analyzer.planRewrite(plan.edits[0].newText, 'rc4', options);
  assert.equal(reverse.warnings.length, 1);
  assert.match(reverse.warnings[0], /CNT=0.*FINE/);
  const stable = 'NOP\nLABEL "L10"\nI[1]=1\nGOTO "L10"\nEND';
  assert.deepEqual(analyzer.planRewrite(stable, 'rc5', options).warnings, []);
  assert.deepEqual(analyzer.planRewrite('NOP\nEND', 'rc5', options), { edits: [], warnings: [] });
});
