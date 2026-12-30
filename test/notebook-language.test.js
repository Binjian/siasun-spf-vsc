const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const { TextDocument } = require('vscode-languageserver-textdocument');
const { createAnalyzer } = require('../out/analysis');
const { notebookId } = require('../out/notebookLanguage');
const { SpfDocument } = require('../out/service');

let analyzer;
test.before(async () => { analyzer = await createAnalyzer(); });
test.after(() => analyzer.dispose());

function cell(text, dialect = 'rc5', libraries) {
  const doc = TextDocument.create('vscode-notebook-cell:/jobs/demo.ipynb#cell1', notebookId, 1, text);
  const service = new SpfDocument(doc, dialect, analyzer, new Set(['profileAlias']), libraries);
  const at = (token, delta = 0) => {
    assert.ok(text.includes(token), token);
    return doc.positionAt(text.indexOf(token) + delta);
  };
  const end = doc.positionAt(text.length);
  const complete = (position = end) => service.completions(position, true).map(item => item.label);
  return { service, at, end, complete };
}

const guests = [
  ['PYTHON', 'python', 'return x + y', 'elif'],
  ['RUST', 'rust', 'x + y', 'let'],
  ['C', 'c', 'return x + y;', 'sizeof'],
  ['CPP', 'cpp', 'return x + y;', 'constexpr'],
  ['C++', 'cpp', 'return x + y;', 'static_cast'],
];

for (const dialect of ['rc4', 'rc5']) {
  const rc4 = dialect === 'rc4';
  const register = rc4 ? 'I1' : 'I[1]';
  const instruction = rc4 ? 'ADD I1 7' : 'I[1] = 7';
  const name = rc4 ? 'bump' : 'bump.spf';
  const motion = rc4 ? 'MOVJ P1 VJ=20 ACC=50 CNT=0' : 'MOVJ P[1] V=20 ACC=50 FINE';
  const label = rc4 ? 'L10' : '"retry🤖"';
  const definition = rc4 ? label : 'LABEL ' + label;

  test(dialect + ' native cells distinguish fragments, jobs and complete programs', () => {
    for (const text of ['', '  ', '// 🤖\n\n// Comment', instruction, '\r\n' + instruction + '\r\n',
      '%%job ' + name + '\r\n\r\n' + instruction, '%%program\nNOP\n' + instruction + '\nEND',
      '%%check\r\n#JOB\r\n#INST\r\nNOP\r\n' + instruction + '\r\nEND']) {
      assert.deepEqual(cell(text, dialect).service.diagnostics(), [], text);
    }
    assert.ok(cell('%%program\n' + instruction, dialect).service.diagnostics().length);
    assert.match(cell('NOP\nEND', dialect).service.diagnostics()[0].message, /%%program/);
    assert.match(cell('%%job ' + (rc4 ? 'wrong.spf' : 'wrong'), dialect).service.diagnostics()[0].message, /%%job/);
    assert.equal(cell('%%job ' + name + '\r\n\r\nINVALID', dialect).service.diagnostics()[0].range.start.line, 2);
    const blank = cell('', dialect).complete();
    for (const word of ['PROGRAM', 'NOP', 'END']) assert.ok(!blank.includes(word));
    for (const word of ['MOVJ', '%trace', '%%program']) assert.ok(blank.includes(word));
    assert.ok(cell('%%program\n', dialect).complete().includes('NOP'));
  });

  test(dialect + ' cell diagnostics, definitions and replacements use original UTF-16 coordinates', () => {
    const header = '%%job ' + name + '\r\n\r\n// 🤖\r\n';
    const jump = 'GOTO ' + label;
    const missing = cell(header + jump, dialect);
    const issue = missing.service.diagnostics()[0];
    assert.equal(issue.code, 'label');
    assert.deepEqual(issue.range, { start: { line: 3, character: 5 }, end: missing.end });
    const { service, at } = cell(header + definition + '\r\n' + jump + '\r\n' + motion, dialect);
    const target = at(jump, 6);
    assert.deepEqual(service.diagnostics(), []);
    assert.deepEqual(service.definitions(target)[0].range.start, at(label));
    assert.deepEqual(service.references(target, false)[0].range.start, at(jump, 5));
    assert.deepEqual(service.symbols()[0].range.start, at(label));
    assert.equal(service.prepareRename(target), null);
    assert.equal(service.rename(target, 'other', true), null);
    assert.deepEqual(service.format({ tabSize: 2, insertSpaces: true }), []);
    const position = at('MOVJ ', 5);
    assert.match(service.hover(at('MOVJ')).contents.value, new RegExp(dialect.toUpperCase()));
    assert.match(service.signatureHelp(position).signatures[0].label, rc4 ? /VJ=/ : /V =/);
    const operand = service.completions(position, true).find(item => item.label === (rc4 ? 'P1' : 'P[1]'));
    assert.deepEqual(operand.textEdit.range.start, position);
    const partial = cell(header + (rc4 ? 'GOTO L' : 'GOTO "re') + '\r\n' + definition, dialect);
    const cursor = partial.at('GOTO ', rc4 ? 6 : 8);
    const edit = partial.service.completions(cursor, false).find(item => item.label === label).textEdit;
    assert.deepEqual(edit.range, { start: { line: 3, character: 5 }, end: cursor });
    assert.ok(!partial.service.diagnostics().some(item => /NOP|ends with END/.test(item.message)));
  });

  for (const command of ['%%compile', '%%plus']) {
    test(dialect + ' ' + command + ' keeps all HOST guest scopes separate in one cell', () => {
      const lines = [command + ' --hosted', '; 🤖'];
      for (const [i, [tag, , body]] of guests.entries()) lines.push(
        'HOST ' + tag + ' sum' + i + '(x: INT, y: INT) -> INT', '    ' + body, 'ENDHOST',
        register + ' = sum' + i + '(1, 2)');
      const text = lines.join('\r\n');
      const { service, at, complete } = cell(text, dialect);
      assert.deepEqual(service.diagnostics(), []);
      assert.match(service.hover(at('--hosted')).contents.value, /permission/);
      for (const [i, [, , , keyword]] of guests.entries()) {
        const call = at('sum' + i + '(1');
        const guest = { line: 3 + 4 * i, character: 4 };
        assert.ok(complete(guest).includes(keyword));
        assert.ok(complete(guest).includes('x'));
        assert.ok(!complete(guest).includes('profileAlias'));
        assert.equal(service.signatureHelp(guest), null);
        assert.deepEqual(service.definitions(call)[0].range.start, at('sum' + i + '(x'));
        assert.equal(service.hover(call).contents.value, lines[2 + 4 * i]);
        assert.equal(service.signatureHelp(at('sum' + i + '(1, 2', 8)).activeParameter, 1);
        assert.ok(complete(call).includes('profileAlias'));
      }
      const mismatch = cell(text.replace('sum1(1, 2)', 'sum1(1)'), dialect);
      assert.deepEqual(mismatch.service.diagnostics()[0].range.start, mismatch.at('sum1(1)'));
      const draft = cell(command + ' --hosted\nHOST C a() -> INT\n    CALL ', dialect);
      assert.ok(draft.service.diagnostics().length);
      assert.deepEqual(draft.complete(), []);
      assert.equal(draft.service.needsJobs(draft.end), false);
    });
  }

  for (const language of ['c', 'cpp', 'rust']) for (const link of ['static', 'dynamic']) {
    test([dialect, language, link, 'library signatures in compiled and executable cells'].join(' '), () => {
      const functions = { twice: { parameters: ['x'], input_types: [], result_type: null } };
      const libraries = { sdk: { language, link, functions } };
      assert.deepEqual(cell('%libraries sd', dialect, libraries).complete(), ['sdk']);
      for (const command of ['%%compile', '%%plus']) {
        const header = command + ' --libraries --link ' + link + '\r\nIMPORT LIBRARY sdk\r\n';
        const prefix = header + register + ' = sdk.';
        const { service, at } = cell(prefix + 'twice(1)', dialect, libraries);
        assert.deepEqual(service.diagnostics(), []);
        assert.match(service.hover(at('twice')).contents.value, /sdk\.twice/);
        assert.match(service.signatureHelp(at('1)')).signatures[0].label, /sdk\.twice/);
        assert.deepEqual(cell(prefix, dialect, libraries).complete(), ['twice']);
        const invalid = cell(prefix + 'twice(1, 2)', dialect, libraries);
        assert.deepEqual(invalid.service.diagnostics()[0].range.start, invalid.at('twice'));
      }
    });
  }
}

test('magic and option edits include punctuation and preserve following arguments', () => {
  const { service, at } = cell('  %%compile --libraries --link dynamic');
  const edit = service.completions(at('compile', 2), false).find(item => item.label === '%%compile').textEdit;
  assert.deepEqual(edit.range, { start: at('%%'), end: at(' --') });
  assert.deepEqual(service.hover(at('compile')).range, edit.range);
  assert.match(service.hover(at('--link')).contents.value, /static or dynamic/);
  assert.deepEqual(cell('%tr').complete(), ['%trace']);
  assert.deepEqual(cell('%lib').complete(), ['%libraries']);
  assert.deepEqual(cell('%backend ').complete(), ['vm', 'sim', 'native', 'jit']);
  assert.deepEqual(cell('%%plus --').complete(), ['--hosted', '--libraries', '--scratch']);
  assert.deepEqual(cell('%%compile --libraries --l').complete(), ['--link']);
  assert.deepEqual(cell('%%compile --scratch ').complete(), []);
  assert.deepEqual(cell('%libraries sdk --link ').complete(), ['static', 'dynamic']);
  for (const text of ['%typo', '%%plus --link static', '%%compile --hosted --hosted', '%%plus --scratch x']) {
    assert.equal(cell(text).service.diagnostics()[0].range.start.line, 0);
  }
});

test('magic arguments and guidance prompts stay opaque to SPF tools', () => {
  for (const text of ['%trace', '%decode_step "MOVJ "', '%%generate\nMOVJ ', '%%generate_plus --lean\nCALL ']) {
    const { service, end } = cell(text);
    assert.deepEqual(service.diagnostics(), []);
    assert.equal(service.needsJobs(end), false);
    assert.equal(service.signatureHelp(end), null);
    if (end.line) {
      assert.equal(service.hover({ line: 1, character: 1 }), null);
      assert.deepEqual(service.completions(end, true), []);
    }
  }
});

test('TextMate selects native, prompt and SPF+ scopes using the first cell line', async t => {
  const onig = require('vscode-oniguruma');
  const { Registry } = require('vscode-textmate');
  const grammars = ['spf-notebook', 'plus', 'spf'].map(name => require('../syntaxes/' + name + '.tmLanguage.json'));
  const contribution = require('../package.json').contributes.grammars.find(item => item.language === notebookId);
  assert.equal(contribution.scopeName, grammars[0].scopeName);
  assert.equal(contribution.path, './syntaxes/spf-notebook.tmLanguage.json');
  await onig.loadWASM(fs.readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm')));
  const registry = new Registry({
    onigLib: Promise.resolve(onig),
    loadGrammar: async scopeName => grammars.find(raw => raw.scopeName === scopeName) ?? {
      scopeName, patterns: [{ name: 'keyword.' + scopeName, match: 'return' }],
    },
  });
  t.after(() => registry.dispose());
  const grammar = await registry.loadGrammar(grammars[0].scopeName);
  function tokenize() {
    let stack;
    return (line, word) => {
      const { tokens, ruleStack } = grammar.tokenizeLine(line, stack);
      stack = ruleStack;
      const index = line.indexOf(word);
      return tokens.find(token => token.startIndex <= index && index < token.endIndex).scopes;
    };
  }
  const native = tokenize();
  assert.match(native('%%program', '%%program').at(-1), /^keyword.control.magic/);
  assert.match(native('NOP', 'NOP').at(-1), /^keyword.control.siasun-spf$/);
  assert.match(native('MOVJ P1 VJ=10', 'MOVJ').at(-1), /^support.function.motion/);
  assert.ok(!native('%%plus', '%%plus').at(-1).includes('magic'));
  const prompt = tokenize();
  prompt('%%generate_plus', '%%generate_plus');
  assert.match(prompt('MOVJ', 'MOVJ').at(-1), /^string.unquoted.prompt/);
  assert.match(tokenize()('%trace', '%trace').at(-1), /^keyword.control.magic/);
  for (const magic of ['%%plus', '%%compile']) {
    const scopes = tokenize();
    assert.match(scopes('  ' + magic + ' --hosted', '--hosted').at(-1), /^variable.parameter/);
    for (const [tag, id] of guests) {
      assert.match(scopes('HOST ' + tag + ' sum() -> INT', 'sum').at(-1), /^entity.name.function/);
      const guest = scopes('    return 0;', 'return');
      assert.equal(guest.at(-1), 'keyword.source.' + id);
      assert.ok(guest.some(name => contribution.embeddedLanguages[name] === id));
      assert.match(scopes('ENDHOST', 'ENDHOST').at(-1), /^storage.type/);
    }
  }
});
