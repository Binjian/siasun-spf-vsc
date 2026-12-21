const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createAnalyzer } = require('../out/analysis');

let analyzer;
test.before(async () => { analyzer = await createAnalyzer(); });
test.after(() => analyzer.dispose());

for (const dialect of ['rc4', 'rc5']) {
  test('counter example parses only as ' + dialect, () => {
    const source = fs.readFileSync(path.join(__dirname, '../examples/counter-' + dialect + '.spf'), 'utf8');
    const { issues, labels } = analyzer.analyze(source, dialect);
    assert.deepEqual(issues, []);
    assert.equal(labels.length, 2);
    assert.equal(labels[0].name, labels[1].name);
    const other = analyzer.analyze(source, dialect === 'rc4' ? 'rc5' : 'rc4');
    assert.ok(other.issues.some(issue => issue.kind === 'syntax'));
  });
}

test('job sections preserve CRLF and UTF-16 offsets after free-text metadata and Unicode', () => {
  const source = [
    '#JOB', 'COMMENT = unclosed "', '#INST', 'NOP', '! 机械臂 🤖', 'MOVL VL=20', 'END', '#PARAM', 'unparsed metadata',
  ].join('\r\n');
  const { issues } = analyzer.analyze(source, 'rc5');
  assert.equal(issues.length, 1);
  assert.equal(issues[0].start, source.indexOf('MOVL'));
  assert.match(issues[0].message, /ACC/);
  const fixed = source.replace('MOVL VL=20', 'MOVL PR[I[1]] V = R[2] ACC = 50 FINE');
  assert.deepEqual(analyzer.analyze(fixed, 'rc5').issues, []);
});

test('markers in multiline strings, quoted comments and comparisons do not change sections', () => {
  const source = '#INST\nNOP\n// "ignored\nSET S[1] "first\n#PARAM\nlast"\nIF I[1] != 0 : GOTO "x"\nLABEL "x"\nEND\n#PARAM\n???';
  const result = analyzer.analyze(source, 'rc5');
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.labels.map(label => label.name), ['x', 'x']);
  assert.ok(result.ignored.some(span => source.slice(span.start, span.end).includes('first\n#PARAM')));
});

test('report missing and empty job bodies, allow an empty editor', () => {
  assert.match(analyzer.analyze('#JOB\n#INFO\n', 'rc5').issues[0].message, /#INST/);
  assert.match(analyzer.analyze('#INST\n#PARAM\n', 'rc4').issues[0].message, /empty/);
  assert.deepEqual(analyzer.analyze('', 'rc4').issues, []);
});

test('check RC5 termination but allow compact process-specific moves', () => {
  const missing = analyzer.analyze('NOP\nMOVL P[1] V = 25 ACC = 50\nEND', 'rc5');
  assert.match(missing.issues[0].message, /FINE or CNT/);
  const stud = 'NOP\nSTUDJ P1 VJ=20 ACC=100 CNT=0 INTERLOCK=1 GUN = 1 PROGNo = 3\nEND';
  assert.deepEqual(analyzer.analyze(stud, 'rc5').issues, []);
  assert.match(analyzer.analyze('NOP\n\nEND', 'rc5').issues[0].message, /blank line/);
});

test('numeric RC4 targets share a key and RC5 labels preserve quoted names', () => {
  const legacy = analyzer.analyze('NOP\nL010\nGOTO L 10\nGOTO LABEL 10\nIF IN#1=ON L10\nEND', 'rc4');
  assert.deepEqual(legacy.issues, []);
  assert.deepEqual(legacy.labels.map(label => label.name), ['10', '10', '10', '10']);
  const source = 'NOP\nLABEL "01"\nLABEL "01"\nGOTO "1"\nEND';
  const { issues } = analyzer.analyze(source, 'rc5');
  assert.deepEqual(issues.map(issue => source.slice(issue.start, issue.end)), ['"01"', '"1"']);
  assert.match(issues[0].message, /Duplicate/);
  assert.match(issues[1].message, /No matching/);
});

test('skip oversized input without breaking the next parse', () => {
  assert.equal(analyzer.analyze(' '.repeat(1_000_001), 'rc5').issues[0].kind, 'limit');
  assert.deepEqual(analyzer.analyze('NOP\nEND\n', 'rc5').issues, []);
});
