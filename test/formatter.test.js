const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { Language, Parser } = require('web-tree-sitter');
const { createAnalyzer } = require('../out/analysis');
const { formatInstructions } = require('../out/formatter');

let analyzer;
test.before(async () => { analyzer = await createAnalyzer(); });
test.after(() => analyzer.dispose());
const spaces = { tabSize: 2, insertSpaces: true };
const defaults = { tabSize: 4, insertSpaces: true };

function check(dialect, source, expected, options = spaces, range) {
  const edits = analyzer.format(source, dialect, options, range);
  let start = 0;
  let result = '';
  for (const edit of edits) {
    assert.ok(start <= edit.start && edit.start <= edit.end);
    if (range) assert.ok(edit.start >= range.start && edit.start < range.end && edit.end <= range.end);
    assert.match(source.slice(edit.start, edit.end), /^[ \t]*$/);
    assert.match(edit.newText, /^[ \t]*$/);
    result += source.slice(start, edit.start) + edit.newText;
    start = edit.end;
  }
  result += source.slice(start);
  assert.equal(result, expected);
  assert.deepEqual(analyzer.analyze(result, dialect).issues.filter(i => i.kind !== 'label'), []);
  const adjusted = range && { start: range.start, end: range.end + result.length - source.length };
  assert.deepEqual(analyzer.format(result, dialect, options, adjusted), [], 'format twice should be a no-op');
}

test('RC4 indents IF blocks and preserves inline jumps, compact motion parameters and comments', () => {
  const source = [
    'NOP', 'IF THEN I1 = 1', 'OUT OT#1 = OFF', 'IF IN#1=ON L10', 'ADD   I1   2',
    'ELSE IF I1=3', 'WHILE I1<3 L10', 'ELSE', '; Keep   this  line',
    'MOVJ   P1 VJ= 20 ACC= 50 CNT= 0', 'ENDIF', 'L10', 'END',
  ];
  check('rc4', source.join('\n'), [
    'NOP', 'IF THEN I1=1', '\tOUT OT#1=OFF', '\tIF IN#1=ON L10', '\tADD I1 2',
    'ELSE IF I1=3', '\tWHILE I1<3 L10', 'ELSE', '\t; Keep   this  line',
    '\tMOVJ P1 VJ=20 ACC=50 CNT=0', 'ENDIF', 'L10', 'END',
  ].join('\n'), { tabSize: 4, insertSpaces: false });
});

test('RC5 nests loops and conditional blocks, distinguishing binary minus and negative numbers', () => {
  check('rc5', [
    'NOP', 'FOR I[1]=1 I[1] <= 3 STEP 1', 'WHILE I[2] > 0', 'IF I[1] == 1',
    'I[2]=I[2]--1', 'ELSE', 'I[2]=I[2]*-2', 'ENDIF', 'BREAK', 'ENDWHILE', 'ENDFOR', 'END',
  ].join('\n'), [
    'NOP', 'FOR I[1] = 1 I[1] <= 3 STEP 1', '  WHILE I[2] > 0', '    IF I[1] == 1',
    '      I[2] = I[2] - -1', '    ELSE', '      I[2] = I[2] * -2', '    ENDIF',
    '    BREAK', '  ENDWHILE', 'ENDFOR', 'END',
  ].join('\n'));
});

test('RC5 normalizes mixed indentation, nested indexes, parentheses and signed operands', () => {
  check('rc5', [
    '  NOP', '\tLABEL "loop"', '   FOR I [ 1 ]=3 I [ 1 ] >= 1 STEP - 1',
    '\t IF I [ 1 ] == 2', ' I [ I [ 1 ] ]= ( ( PR [ 2 ] . x + 1 )*- 2 )>>1',
    '     ELSE', '\t\tPR [ 1 ]. z= - 1', 'ENDIF', '  ENDFOR', '  END',
  ].join('\n'), [
    'NOP', 'LABEL "loop"', '    FOR I[1] = 3 I[1] >= 1 STEP -1',
    '        IF I[1] == 2', '            I[I[1]] = ((PR[2].x + 1) * -2) >> 1',
    '        ELSE', '            PR[1].z = -1', '        ENDIF', '    ENDFOR', 'END',
  ].join('\n'), defaults);
});

test('RC5 keeps required separators for standalone bracketed operands and motion suffixes', () => {
  check('rc5', [
    'NOP', 'LASERWELDON [ 1 ]', 'LSENSORTRACKON [ 1 ] OFFY=0 OFFZ=- 3',
    'MOVJ P [ 1 ] V=20 ACC=50 FINE:ARCON[ 1 ][ 2 ]', 'END',
  ].join('\n'), [
    'NOP', 'LASERWELDON [1]', 'LSENSORTRACKON [1] OFFY = 0 OFFZ = -3',
    'MOVJ P[1] V = 20 ACC = 50 FINE : ARCON [1] [2]', 'END',
  ].join('\n'));
});

test('RC4 separates offset values and inline comments while keeping compact parameters', () => {
  check('rc4', [
    'NOP  ', 'IF THEN I1 = 1', '\tTF # 2', ' \t ', 'MOVJ P1 VJ= 20 OFFSET= 0 ,1,2 ,  3;  keep   me  ',
    'ADD I1 1 // increment', 'ENDIF\t', 'END  ',
  ].join('\r\n'), [
    'NOP', 'IF THEN I1=1', '    TF #2', '', '    MOVJ P1 VJ=20 OFFSET=0, 1, 2, 3  ;  keep   me  ',
    '    ADD I1 1  // increment', 'ENDIF', 'END',
  ].join('\r\n'), defaults);
});

test('trailing whitespace is removed only from selected code, including the last instruction', () => {
  const header = '#JOB\r\nNAME = test   \r\n#INST\r\n';
  const footer = '\r\n#PARAM\r\nX = 0  \r\n';
  const literal = '"first  \r\n  [ 2 ] + 3  "';
  const source = header + ['NOP   ', '// Keep   ', 'SET S[1] ' + literal + '  \t', 'I[1]=1   ', 'END \t'].join('\r\n') + footer;
  check('rc5', source, header + [
    'NOP', '// Keep   ', 'SET S[1] ' + literal, 'I[1] = 1', 'END',
  ].join('\r\n') + footer);
  check('rc5', source, source.replace('I[1]=1   ', 'I[1] = 1'), defaults,
    { start: source.indexOf('I[1]'), end: source.indexOf('END') });
});

test('RC5 indents each label body once, including comments and inline jumps', () => {
  const expected = [
    'NOP', '! Setup', 'SET I[1] 0', 'LABEL "L10"', '  ! Check loop limit', '  IF I[1] >= I[2] : GOTO "L99"',
    '  I[1] = I[1] + 1', '  GOTO "L10"', 'LABEL "L90"', 'LABEL "L99"', '  // Finished', '  RET', 'END',
  ];
  check('rc5', expected.map(line => line.trimStart()).join('\n'), expected.join('\n'));
});

test('RC5 labels respect enclosing blocks and do not leak into the next branch', () => {
  const expected = [
    'NOP', 'LABEL "outer"', '  IF I[1] == 0', '    LABEL "inner"', '      PAUSE', '    LABEL "other"',
    '      GOTO "inner"', '  ELSE', '    PAUSE', '  ENDIF', '  GOTO "outer"', 'END',
  ];
  check('rc5', expected.map(line => line.trimStart()).join('\n'), expected.join('\n'));
});

test('RC5 selection uses labels before the range and ignores label text in strings and comments', () => {
  const expected = [
    'NOP', '! LABEL "fake"', 'SET S[1] "first', 'LABEL fake', 'last"', 'PAUSE',
    'LABEL "start"', '  I[1] = 0', '  WHILE I[1] < 3', '    I[1] = I[1] + 1', '  ENDWHILE', 'END',
  ];
  const source = expected.map(line => line.trimStart()).join('\r\n');
  check('rc5', source, expected.join('\r\n'));
  const range = { start: source.indexOf('I[1] = I'), end: source.indexOf('ENDWHILE') };
  check('rc5', source, source.replace('I[1] = I', '\t\tI[1] = I'),
    { tabSize: 4, insertSpaces: false }, range);
});

test('switch cases distinguish branch bodies from inline IF instructions', () => {
  const source = [
    'NOP', 'SWITCH I[1]', 'CASE I[2]', 'IF I[1] != 0 : GOTO "next"', 'I[1]=1', 'BREAK',
    'DEFAULT', 'PAUSE', 'BREAK', 'ENDSWITCH', 'LABEL "next"', 'END',
  ];
  check('rc5', source.join('\n'), [
    'NOP', 'SWITCH I[1]', '  CASE I[2]', '    IF I[1] != 0 : GOTO "next"', '    I[1] = 1', '    BREAK',
    '  DEFAULT', '    PAUSE', '    BREAK', 'ENDSWITCH', 'LABEL "next"', 'END',
  ].join('\n'));
});

test('job body edits preserve header, metadata, Unicode offsets, CRLF, multiline strings and comments', () => {
  const header = '#JOB\r\nCOMMENT   🤖  "unused\r\n#INST\r\n';
  const footer = '\r\n#PARAM\r\nx=  data\r\n';
  const literal = '"first  🤖\r\n#PARAM\r\n   IF  x= y  "';
  const source = header + [
    'NOP', 'IF I[1] == 0', '! 机械臂 🤖', 'SET   S[1] ' + literal, '//   x=y', 'I[1]=2', 'ENDIF', 'END',
  ].join('\r\n') + footer;
  check('rc5', source, header + [
    'NOP', 'IF I[1] == 0', '  ! 机械臂 🤖', '  SET S[1] ' + literal, '  //   x=y', '  I[1] = 2', 'ENDIF', 'END',
  ].join('\r\n') + footer);
  assert.deepEqual(analyzer.format(source, 'rc5', spaces, { start: 0, end: header.length }), []);
});

test('range formatting respects full-document indentation and excludes the next line', () => {
  const source = 'NOP\nWHILE I[1] < 3\nI[1]=I[1]+1\nI[2]=2\nENDWHILE\nEND';
  const range = { start: source.indexOf('I[1]='), end: source.indexOf('I[2]') };
  check('rc5', source, source.replace('I[1]=I[1]+1', '    I[1] = I[1] + 1'),
    { tabSize: 4, insertSpaces: true }, range);
  const partial = { start: range.start + 4, end: range.start + 5 };
  check('rc5', source, source.replace('I[1]=', 'I[1] ='), spaces, partial);
});

test('only whitespace outside application-specific parameters and inline comments changes', () => {
  check('rc5', 'NOP\nSTUDJ P1 VJ=20 ACC=100 CNT=0 INTERLOCK=1 GUN=1 PROGNo=3   ; x  =  2\nEND',
    'NOP\nSTUDJ P1 VJ = 20 ACC = 100 CNT = 0 INTERLOCK = 1 GUN = 1 PROGNo = 3   ; x  =  2\nEND');
});

test('syntax errors, missing job bodies, size limits and empty ranges return no edits', () => {
  for (const source of [
    '', 'NOP\nI[1]=0\n\nEND', 'NOP\nI[1]=0\nIF I[2] == 0\nEND', '#JOB\nNOP\nI[1]=0\nEND',
    'NOP\nI[1]=0\nEND' + '\n'.repeat(1_000_000),
  ]) assert.deepEqual(analyzer.format(source, 'rc5', spaces), []);
  assert.deepEqual(analyzer.format('NOP\nI[1]=1\nEND', 'rc5', spaces, { start: 8, end: 8 }), []);
  // A label warning does not block formatting a syntactically complete program.
  check('rc5', 'NOP\nI[1]=1\nGOTO "missing"\nEND', 'NOP\nI[1] = 1\nGOTO "missing"\nEND');
});

test('a timeout or changed syntax tree or operand on reparse discards the entire edit set', async t => {
  const parser = new Parser();
  t.after(() => parser.delete());
  parser.setLanguage(await Language.load(path.join(__dirname, '../parsers/rc5.wasm')));
  const source = 'NOP\nI[1]=1\nEND';
  const section = { start: 0, end: source.length };
  for (const unexpected of [null, 'NOP\nPAUSE\nEND', 'NOP\nI[1] = 2\nEND']) {
    let count = 0;
    function parse(candidate) {
      if (++count === 1) return parser.parse(candidate);
      assert.equal(candidate, 'NOP\nI[1] = 1\nEND');
      return unexpected === null ? null : parser.parse(unexpected);
    }
    assert.deepEqual(formatInstructions(source, section, 'rc5', spaces, section, parse, 1_000_000), []);
    assert.equal(count, 2);
  }
});
