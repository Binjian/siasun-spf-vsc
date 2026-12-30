const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const { CompletionItemKind, InsertTextFormat, SymbolKind } = require('vscode-languageserver/node');
const { TextDocument } = require('vscode-languageserver-textdocument');
const { createAnalyzer } = require('../out/analysis');
const { plusId } = require('../out/plus');
const { SpfDocument } = require('../out/service');

let analyzer;
test.before(async () => { analyzer = await createAnalyzer(); });
test.after(() => analyzer.dispose());

const guests = [
  ['PYTHON', 'python', 'return x + y', 'elif'],
  ['RUST', 'rust', 'let z = x + y; z', 'let'],
  ['C', 'c', 'const int z = x + y; return z;', 'sizeof'],
  ['CPP', 'cpp', 'auto z = x + y; return z;', 'constexpr'],
  ['C++', 'cpp', 'return static_cast<int>(x + y);', 'static_cast'],
];

function editor(text, dialect, aliases = []) {
  const doc = TextDocument.create('file:///jobs/test.spfplus', plusId, 1, text);
  const service = new SpfDocument(doc, dialect, analyzer, new Set(aliases));
  const at = (token, delta = 0) => {
    const index = text.indexOf(token);
    assert.notEqual(index, -1, token);
    return doc.positionAt(index + delta);
  };
  return { service, at, eof: doc.positionAt(text.length) };
}

for (const dialect of ['rc4', 'rc5']) {
  const reg = dialect === 'rc4' ? 'I1' : 'I[1]';
  for (const [tag, id, expression, keyword] of guests) {
    const header = 'HOST ' + tag + ' combine(x: INT, y: INT) -> INT';
    const comment = id === 'python' ? '#' : '//';
    const source = [
      '; 🤖 机器人', header, '    ' + comment + ' ENDHOST MOVJ 🤖', '    ' + expression,
      'ENDHOST', 'ALIAS counter = ' + reg, 'CONST step = 2',
      'PROC bump(dst)', '    dst = combine(dst, step)', 'ENDPROC',
      'CALL bump(counter)', 'IF TRUE: counter = combine((counter + 1), 3)',
    ].join('\r\n');

    test(dialect + ' ' + tag + ' indexes HOST signatures and respects UTF-16 guest boundaries', () => {
      const { service, at } = editor(source, dialect, ['profileAlias']);
      assert.deepEqual(service.diagnostics(), []);
      const declaration = at('combine(x');
      const call = at('combine(dst');
      assert.deepEqual(service.definitions(call)[0].range.start, declaration);
      assert.deepEqual(service.references(declaration, false).map(item => item.range.start), [call, at('combine((')]);
      assert.equal(service.hover(call).contents.value, header);
      assert.match(service.hover(at('HOST ' + tag)).contents.value, /offline/);
      assert.equal(service.symbols().find(item => item.name === 'combine').kind, SymbolKind.Function);
      assert.equal(service.jobAt(call), undefined);
      assert.equal(service.hover(at('MOVJ')), null);
      const completions = service.completions(at(expression), true).map(item => item.label);
      for (const expected of [keyword, 'x', 'y']) assert.ok(completions.includes(expected), expected);
      for (const unexpected of ['CALL', 'HOST C', 'counter', 'profileAlias', 'combine', 'step']) {
        assert.ok(!completions.includes(unexpected), unexpected);
      }
      assert.equal(service.signatureHelp(at('combine((counter', 9)).activeParameter, 0);
      const hints = service.signatureHelp(at('3)'));
      assert.equal(hints.activeParameter, 1);
      assert.equal(hints.signatures[0].label, header);
      assert.deepEqual(hints.signatures[0].parameters.map(p => p.label), ['x: INT', 'y: INT']);
      assert.equal(service.signatureHelp(at('3)', 2)), null);
      assert.deepEqual(service.format({ tabSize: 2, insertSpaces: true }), []);
      assert.ok(analyzer.analyze('NOP\n' + source + '\nEND', dialect).issues.some(i => i.kind === 'syntax'));
    });

    test(dialect + ' ' + tag + ' keeps guests opaque and recovers incomplete calls and bodies', () => {
      const fragment = header + '\n    CALL bogus\n    I1 = combine(42, 0)\nENDHOST\n';
      const { service, at, eof } = editor(fragment + reg + ' = co', dialect);
      assert.equal(service.needsJobs(at('bogus')), false);
      assert.equal(service.jobAt(at('bogus')), undefined);
      assert.deepEqual(service.definitions(at('combine(42')), []);
      assert.equal(service.signatureHelp(at('42')), null);
      assert.deepEqual(service.references(at('combine(x'), false), []);
      const find = snippets => service.completions(eof, snippets).find(item => item.label === 'combine');
      assert.equal(find(true).kind, CompletionItemKind.Function);
      assert.equal(find(true).insertTextFormat, InsertTextFormat.Snippet);
      assert.equal(find(true).insertText, 'combine(${1:0}, ${2:0})');
      assert.equal(find(false).insertText, 'combine(0, 0)');
      const draft = editor(fragment + reg + ' = combine((1 + 2), ', dialect);
      assert.equal(draft.service.signatureHelp(draft.eof).activeParameter, 1);
      for (const prefix of ['CALL ', reg + ' += ', 'IF ' + reg + ' == ', 'CONST n = ', 'B1 = ', 'R[1] = ']) {
        const other = editor(fragment + prefix, dialect);
        assert.ok(!other.service.completions(other.eof, false).some(item => item.label === 'combine'));
      }
      const missingEnd = editor(header + '\n    CALL ', dialect);
      assert.ok(missingEnd.service.diagnostics().some(item => item.code === 'syntax'));
      assert.equal(missingEnd.service.needsJobs(missingEnd.eof), false);
      assert.deepEqual(missingEnd.service.completions(missingEnd.eof, false, ['bogus']), []);
    });

    test(dialect + ' ' + tag + ' checks HOST declarations, assignments and arguments', () => {
      const block = [header, '    ' + expression, 'ENDHOST', ''].join('\n');
      const errors = [
        ['CALL combine(1, 2)', /Assign the result/],
        [reg + ' = unknown(1, 2)', /Unknown HOST/],
        ['PROC unused\n' + reg + ' = combine(1)\nENDPROC', /Expected 2 arguments/],
        ['B1 = combine(1, 2)', /result requires an I register/],
        ['CONST n = 1\nn = combine(1, 2)', /result requires an I register/],
        ['ALIAS value = R[1]\nvalue = combine(1, 2)', /result requires an I register/],
        ['ALIAS port = IN#1\n' + reg + ' = combine(1, port)', /arguments require integer/],
        [reg + ' = combine(B[1] + 1, 2)', /arguments require integer/],
        [reg + ' = combine(1 > 0, 2)', /integer arithmetic/],
        [block, /Duplicate host/],
        ['PROC combine\n RETURN\nENDPROC', /Duplicate procedure/],
      ];
      for (const [line, expected] of errors) {
        const diagnostics = editor(block + line, dialect).service.diagnostics();
        assert.ok(diagnostics.some(item => expected.test(item.message)), line + ': ' + JSON.stringify(diagnostics));
      }
      assert.match(editor(block.replace('y: INT', 'x: INT'), dialect).service.diagnostics()[0].message, /parameter/);
      assert.match(editor(block, dialect, ['combine']).service.diagnostics()[0].message, /Ambiguous/);
      assert.ok(editor(block.replace('-> INT', '-> FLOAT'), dialect).service.diagnostics().length);
      assert.ok(editor(block.replace('ENDHOST', '    ENDHOST'), dialect).service.diagnostics().length);
    });
  }

  test(dialect + ' offers parseable snippets for blocks, language tags and zero-argument calls', () => {
    const empty = editor('', dialect);
    const snippets = empty.service.completions(empty.eof, false).filter(item => item.label.startsWith('HOST '));
    assert.deepEqual(snippets.map(item => item.label), ['HOST PYTHON', 'HOST RUST', 'HOST C', 'HOST CPP']);
    const header = editor('HOST ', dialect);
    const tags = header.service.completions(header.eof, false);
    assert.deepEqual(tags.map(item => item.label), ['PYTHON', 'RUST', 'C', 'CPP']);
    for (const [index, item] of snippets.entries()) {
      assert.equal(item.insertText, 'HOST ' + tags[index].insertText);
      assert.deepEqual(analyzer.analyzePlus(item.insertText).issues, []);
    }
    const draft = editor('HOST C value() -> INT\n    return 1;\nENDHOST\n' + reg + ' = ', dialect);
    assert.equal(draft.service.completions(draft.eof, true).find(item => item.label === 'value').insertText, 'value()');
  });
}

test('TextMate embeds each guest and restores SPF+ at an unindented ENDHOST, even in a guest string', async t => {
  const onig = require('vscode-oniguruma');
  const { Registry } = require('vscode-textmate');
  const raw = require('../syntaxes/plus.tmLanguage.json');
  const { embeddedLanguages } = require('../package.json').contributes.grammars.find(item => item.language === plusId);
  const { indentationRules } = require('../plus-language-configuration.json');
  await onig.loadWASM(fs.readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm')));
  const registry = new Registry({
    onigLib: Promise.resolve(onig),
    // Tiny deterministic guests prove delegation to the correct source scope.
    loadGrammar: async scopeName => scopeName === raw.scopeName ? raw : { scopeName, patterns: [
      { name: 'keyword.' + scopeName, match: 'return' },
      { name: 'string.' + scopeName, begin: '"', end: '"' },
    ] },
  });
  t.after(() => registry.dispose());
  const grammar = await registry.loadGrammar(raw.scopeName);
  const line = 'I1 = a.choose("x\\"//;\\u8f74", "Run") ; done';
  const tokens = grammar.tokenizeLine(line).tokens;
  for (const [text, pattern] of [
    ['\\"', /^constant\.character\.escape/], ['//;', /^string\.quoted/],
    ['\\u8f74', /^constant\.character\.escape/], ['Run', /^string\.quoted/], ['done', /^comment/],
  ]) {
    const pos = line.indexOf(text);
    assert.match(tokens.find(token => token.startIndex <= pos && pos < token.endIndex).scopes.at(-1), pattern);
  }
  const draft = grammar.tokenizeLine('I1 = a.choose("open');
  assert.match(grammar.tokenizeLine('I1 = 2', draft.ruleStack).tokens[0].scopes.at(-1), /^variable.other.register/);
  for (const [tag, language] of guests) {
    let stack;
    function scopes(line, word) {
      const next = grammar.tokenizeLine(line, stack);
      stack = next.ruleStack;
      const index = line.indexOf(word);
      return next.tokens.find(token => token.startIndex <= index && index < token.endIndex).scopes;
    }
    const header = 'HOST ' + tag + ' twice(x: INT) -> INT';
    assert.match(header, new RegExp(indentationRules.increaseIndentPattern));
    assert.match(scopes(header, 'twice').at(-1), /^entity.name.function/);
    const guest = scopes('    return x;', 'return');
    assert.equal(guest.at(-1), 'keyword.source.' + language);
    assert.ok(guest.some(name => embeddedLanguages[name] === language));
    assert.ok(scopes('    ENDHOST', 'ENDHOST').some(name => embeddedLanguages[name] === language));
    assert.match(scopes('    "unfinished', 'unfinished').at(-1), /^string/);
    assert.match('    ENDHOST', new RegExp(indentationRules.decreaseIndentPattern));
    assert.match(scopes('ENDHOST // done', 'ENDHOST').at(-1), /^storage.type/);
    assert.match(scopes('I1 = twice(2)', 'I1').at(-1), /^variable.other.register/);
  }
});
