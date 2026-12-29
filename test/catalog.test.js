const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const { catalog, snippetExample } = require('../out/catalog');

// Expand the tab stops used by our catalog, including mirrored loop counters.
function expand(snippet) {
  const values = new Map();
  const code = snippet.replace(/\$\{(\d+):([^}]+)\}|\$(\d+)/g, (_, index, value, mirror) => {
    if (mirror) {
      assert.ok(values.has(mirror), 'Mirror must follow its placeholder');
      return values.get(mirror);
    }
    assert.equal(Number(index), values.size + 1, 'Keep tab stops consecutive');
    values.set(index, value);
    return value;
  });
  assert.doesNotMatch(code, /\$/);
  const example = code.replaceAll('\t', '    ');
  assert.equal(snippetExample(snippet), example);
  return example;
}

for (const dialect of ['rc4', 'rc5']) {
  test(dialect + ' completions have unique labels, useful help and a motion-free starter', () => {
    const entries = catalog(dialect);
    assert.equal(new Set(entries.map(e => e.label)).size, entries.length);
    for (const { label, description, snippet } of entries) {
      assert.match(label, /^[A-Z][A-Z0-9_]*$/);
      assert.ok(description.trim(), label);
      if (snippet) assert.ok(expand(snippet).trim(), label);
    }
    const find = label => entries.find(e => e.label === label);
    assert.match(expand(find('PROGRAM').snippet), /^NOP\n\/\/ [^\n]+\nEND$/);
    assert.equal(find('ACC').snippet, undefined);
  });
}

test('SPF defaults and block completions use one four-space indent', () => {
  const settings = require('../package.json').contributes.configurationDefaults['[siasun-spf]'];
  assert.equal(settings['editor.detectIndentation'], false);
  assert.equal(settings['editor.insertSpaces'], true);
  assert.equal(settings['editor.tabSize'], 4);
  for (const dialect of ['rc4', 'rc5']) {
    for (const { label, snippet } of catalog(dialect)) {
      if (!snippet?.includes('\n') || label === 'PROGRAM') continue;
      assert.match(snippet, /\n\t\S/, 'Use an editor-relative indent in ' + label);
      assert.match(snippetExample(snippet), /\n    \S/);
    }
  }
});

test('ordinary moves, I/O and loop forms stay specific to each dialect', () => {
  const snippets = dialect => Object.fromEntries(
    catalog(dialect).filter(e => e.snippet).map(e => [e.label, expand(e.snippet)])
  );
  const legacy = snippets('rc4');
  const current = snippets('rc5');
  assert.match(legacy.MOVJ, /^MOVJ P\d+ VJ=\d+ ACC=\d+ CNT=\d+$/);
  assert.match(legacy.MOVL, /^MOVL P\d+ VL=/);
  assert.match(legacy.OUT, /^OUT OT#\d+=(ON|OFF)$/);
  assert.match(legacy.WHILE, /^WHILE .+ L\d+$/);
  assert.equal(legacy.FOR, undefined);
  for (const label of ['MOVJ', 'MOVL', 'MOVC', 'MOVS']) {
    assert.match(current[label], /^MOV. P\[\d+\] V = \d+ ACC = \d+ (FINE|CNT = \d+)$/);
  }
  assert.match(current.OUT, /^OUT DO\[\d+\] [01]$/);
  assert.match(current.FOR, /^FOR I\[(\d+)\] = \d+ I\[\1\] <= \d+ STEP \d+\n.+\nENDFOR$/);
  assert.match(current.WHILE, /\nENDWHILE$/);
});

test('every expanded snippet parses in its own dialect', async t => {
  const { createAnalyzer } = require('../out/analysis');
  const analyzer = await createAnalyzer();
  t.after(() => analyzer.dispose());
  for (const dialect of ['rc4', 'rc5']) {
    const condition = dialect === 'rc4' ? 'IF THEN I1=1' : 'IF I[1] == 1';
    // Supply the surrounding block for entries that insert only one keyword.
    const surround = {
      PROGRAM: ['', ''],
      NOP: ['', '\nEND'],
      END: ['NOP\n', ''],
      ELSE: ['NOP\n' + condition + '\n// First\n', '\n// Second\nENDIF\nEND'],
      ENDIF: ['NOP\n' + condition + '\n// First\n', '\nEND'],
      ENDFOR: ['NOP\nFOR I[1] = 1 I[1] < 4 STEP 1\n', '\nEND'],
      ENDWHILE: ['NOP\nWHILE I[1] > 1\n', '\nEND'],
    };
    for (const { label, snippet } of catalog(dialect)) {
      if (!snippet) continue;
      const [before, after] = surround[label] ?? ['NOP\n', '\nEND'];
      const source = before + expand(snippet) + after;
      const result = analyzer.analyze(source, dialect);
      assert.deepEqual(result.issues.filter(i => i.kind === 'syntax'), [], dialect + ' ' + label + '\n' + source);
    }
  }
});

test('indent block headers but leave RC4 jumps and RC5 inline IF at the current level', () => {
  const rules = require('../language-configuration.json').indentationRules;
  const increase = new RegExp(rules.increaseIndentPattern);
  for (const line of ['IF THEN I1=1', 'WHILE I[1] < 3', 'IF DI[1] != 0', 'ELSE']) {
    assert.match(line, increase);
  }
  for (const line of ['IF IN#1=ON L10', 'WHILE I1<3 L10', 'IF I[1] == 1 : GOTO "next"']) {
    assert.doesNotMatch(line, increase);
  }
  assert.match('  ENDIF', new RegExp(rules.decreaseIndentPattern));
});

test('TextMate distinguishes both dialects, notes, comparisons and multiline strings', async t => {
  const onig = require('vscode-oniguruma');
  const { Registry } = require('vscode-textmate');
  const raw = require('../syntaxes/spf.tmLanguage.json');
  await onig.loadWASM(fs.readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm')));
  const registry = new Registry({
    onigLib: Promise.resolve(onig),
    loadGrammar: async scope => scope === raw.scopeName ? raw : null,
  });
  t.after(() => registry.dispose());
  const grammar = await registry.loadGrammar(raw.scopeName);
  function scopeAt(line, text, previous) {
    const index = line.indexOf(text);
    return grammar.tokenizeLine(line, previous).tokens
      .find(token => token.startIndex <= index && token.endIndex > index).scopes.at(-1);
  }
  assert.match(scopeAt('#INST', '#INST'), /^keyword\.control\.directive/);
  assert.match(scopeAt('IF IN#1=ON L10', 'IN#1'), /^variable\.other\.register/);
  assert.match(scopeAt('MOVJ PR[2] V = 20 ACC = 50 FINE', 'MOVJ'), /^support\.function\.motion/);
  assert.match(scopeAt('IF I[1] != 0', '!='), /^keyword\.operator/);
  for (const line of ['! END', '// END', '; END']) {
    assert.match(scopeAt(line, 'END'), /^comment\.line/);
  }
  const { ruleStack } = grammar.tokenizeLine('SET S[1] "first line');
  assert.match(scopeAt('// END"', 'END', ruleStack), /^string\.quoted/);
});
