const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const vscode = require('vscode');

const execute = vscode.commands.executeCommand;
const target = vscode.ConfigurationTarget.Workspace;

function text(doc) {
  return doc.getText().replaceAll('\r\n', '\n');
}

async function expectText(doc, expected) {
  const deadline = Date.now() + 10000;
  while (text(doc) !== expected && Date.now() < deadline) await delay(50);
  assert.equal(text(doc), expected, doc.fileName);
}

async function replace(editor, source) {
  const doc = editor.document;
  const range = new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length));
  assert.ok(await editor.edit(edit => edit.replace(range, source)));
}

async function expectDiagnostics(doc, dialect, matches = () => true) {
  const deadline = Date.now() + 10000;
  do {
    const problems = vscode.languages.getDiagnostics(doc.uri);
    if (dialect ? problems.length && problems.every(p => p.source === 'SIASUN ' + dialect) && matches(problems) : !problems.length) {
      return problems;
    }
    await delay(50);
  } while (Date.now() < deadline);
  assert.fail(`Expected ${dialect ?? 'no'} diagnostics on ${doc.uri}, got ${JSON.stringify(vscode.languages.getDiagnostics(doc.uri))}`);
}

async function checkProviders(uri, snippet, label) {
  const result = await execute('vscode.executeCompletionItemProvider', uri, new vscode.Position(1, 3));
  const items = result.items.filter(i => (i.label.label ?? i.label) === 'MOVJ');
  assert.equal(items.length, 1, 'Expected exactly one MOVJ completion');
  assert.match(items[0].insertText.value, snippet);
  const hovers = await execute('vscode.executeHoverProvider', uri, new vscode.Position(1, 2));
  assert.equal(hovers.length, 1);
  assert.match(hovers[0].contents.map(c => c.value ?? c).join(' '), /joint/i);
  const targets = await execute('vscode.executeDefinitionProvider', uri, new vscode.Position(2, 6));
  assert.equal(targets.length, 1);
  assert.equal((targets[0].range ?? targets[0].targetRange).start.line, 3);
  const outline = await execute('vscode.executeDocumentSymbolProvider', uri);
  assert.deepEqual(outline.map(symbol => symbol.name), [label]);
}

async function checkHostProviders(folder, config) {
  const guests = [
    ['PYTHON', 'return x + y  # 🤖', 'elif'],
    ['RUST', 'let z = x + y; z', 'let'],
    ['C', 'return x + y;', 'sizeof'],
    ['CPP', 'auto z = x + y; return z;', 'constexpr'],
    ['C++', 'return static_cast<int>(x + y);', 'static_cast'],
  ];
  for (const dialect of ['rc4', 'rc5']) {
    await config.update('dialect', dialect, target);
    const uri = vscode.Uri.file(path.join(folder, 'hosts-' + dialect + '.spfplus'));
    const lines = guests.flatMap(([tag, body], i) => [
      'HOST ' + tag + ' sum' + i + '(x: INT, y: INT) -> INT',
      '    ' + body, 'ENDHOST',
      (dialect === 'rc4' ? 'I1' : 'I[1]') + ' = sum' + i + '(1, 2)',
    ]);
    const source = lines.join('\r\n') + '\r\n';
    // Wait for a real diagnostic and its removal to synchronize with the LSP.
    fs.writeFileSync(uri.fsPath, source.replace('sum0(1, 2)', 'sum0(1)'));
    const doc = await vscode.workspace.openTextDocument(uri);
    assert.equal(doc.languageId, 'siasun-spf-plus');
    const editor = await vscode.window.showTextDocument(doc, { preview: false });
    const [arity] = await expectDiagnostics(doc, 'SPF+');
    assert.match(arity.message, /Expected 2 arguments for HOST sum0/);
    assert.equal(doc.getText(arity.range), 'sum0');
    await replace(editor, source);
    await expectDiagnostics(doc);
    const version = doc.version;
    const outline = await execute('vscode.executeDocumentSymbolProvider', uri);
    const complete = async position => {
      const { items } = await execute('vscode.executeCompletionItemProvider', uri, position);
      return new Map(items.map(item => [item.label.label ?? item.label, item]));
    };
    const snippets = await complete(new vscode.Position(lines.length, 0));
    assert.match(snippets.get('IMPORT LIBRARY').insertText.value, /^IMPORT LIBRARY /);
    for (const label of ['HOST PYTHON', 'HOST RUST', 'HOST C', 'HOST CPP']) {
      assert.match(snippets.get(label).insertText.value, /-> INT[\s\S]+ENDHOST/);
    }
    for (const [i, [, , keyword]] of guests.entries()) {
      const header = 4 * i;
      const name = 'sum' + i;
      const line = header + 3;
      const prefix = lines[line].indexOf(name);
      const call = new vscode.Position(line, prefix + 1);
      assert.ok(outline.some(symbol => symbol.name === name && symbol.kind === vscode.SymbolKind.Function));
      const definitions = await execute('vscode.executeDefinitionProvider', uri, call);
      assert.equal((definitions[0].range ?? definitions[0].targetRange).start.line, header);
      const refs = await execute('vscode.executeReferenceProvider', uri, call);
      assert.deepEqual(refs.map(ref => ref.range.start.line).sort((a, b) => a - b), [header, line]);
      const hovers = await execute('vscode.executeHoverProvider', uri, call);
      assert.ok(hovers.some(hover => hover.contents.some(c => (c.value ?? c).includes(name))));
      const hints = await execute('vscode.executeSignatureHelpProvider', uri,
        new vscode.Position(line, lines[line].indexOf(', ') + 2));
      assert.equal(hints.signatures[0].label, lines[header]);
      assert.equal(hints.activeParameter, 1);
      const calls = await complete(new vscode.Position(line, prefix));
      assert.equal(calls.get(name).kind, vscode.CompletionItemKind.Function);
      const guest = await complete(new vscode.Position(header + 1, 4));
      assert.ok(guest.has(keyword) && guest.has('x') && guest.has('y'), lines[header]);
      assert.ok(!guest.has('CALL') && !guest.has('MOVJ'), lines[header]);
    }
    const edits = await execute('vscode.executeFormatDocumentProvider', uri, { tabSize: 4, insertSpaces: true });
    assert.ok(!edits?.length);
    assert.equal(doc.version, version);
    assert.equal(doc.getText(), source);
  }
}

async function applyFormat(doc, options, range) {
  const edits = range
    ? await execute('vscode.executeFormatRangeProvider', doc.uri, range, options)
    : await execute('vscode.executeFormatDocumentProvider', doc.uri, options);
  assert.ok(edits?.length, 'Expected formatting edits for ' + doc.uri);
  const change = new vscode.WorkspaceEdit();
  change.set(doc.uri, edits);
  assert.ok(await vscode.workspace.applyEdit(change));
}

exports.run = async function run() {
  const root = process.env.SPF_TEST_ROOT;
  const folder = path.join(root, 'jobs');
  assert.equal(vscode.workspace.workspaceFolders[0].uri.fsPath, vscode.Uri.file(folder).fsPath);

  async function openJob(name, source) {
    const file = vscode.Uri.file(path.join(folder, name));
    fs.writeFileSync(file.fsPath, source);
    const job = await vscode.workspace.openTextDocument(file);
    assert.equal(job.languageId, 'siasun-spf', name);
    return vscode.window.showTextDocument(job, { preview: false });
  }

  // A text export must activate SPF support and use RC4 despite the RC5 default.
  const rc4 = 'NOP\nMOVJ P1 VJ=20 ACC=50 CNT=0\nGOTO L10\nL10\nEND';
  const rc5 = 'NOP\nMOVJ P[1] V = 20 ACC = 50 FINE\nGOTO "ready"\nLABEL "ready"\nEND';
  const spaced = rc4.replace('MOVJ ', 'MOVJ    ');
  const first = (await openJob('export.txt', spaced)).document;
  await expectText(first, rc4);
  assert.equal(fs.readFileSync(first.fileName, 'utf8'), spaced);
  await checkProviders(first.uri, /VJ=/, 'L10');
  const config = vscode.workspace.getConfiguration('siasunSpf', first.uri);
  assert.equal(config.get('dialect'), 'rc5');
  assert.equal(config.get('autoFormatOnOpen'), true);
  assert.equal(config.get('autoRewriteOnDialectChange'), true);

  await config.update('autoFormatOnOpen', false, target);
  const missing = spaced.replace('GOTO L10', 'GOTO L20');
  const second = (await openJob('second.TXT', missing)).document;
  const [labelIssue] = await expectDiagnostics(second, 'RC4');
  assert.equal(config.get('guidanceProvider'), 'offline');
  assert.equal(config.get('guidanceLean'), false);
  if (vscode.workspace.isTrusted) {
    const fixes = await execute('vscode.executeCodeActionProvider', second.uri, labelIssue.range, 'quickfix');
    assert.ok(fixes.some(f => f.command?.command === 'siasunSpf.repairBlock'));
  }
  assert.equal(text(second), missing);
  assert.equal(second.isDirty, false);
  await execute('siasunSpf.selectDialect', 'rc5');
  await expectDiagnostics(second, 'RC5');
  assert.equal(text(second), missing, 'An unresolved label must prevent a partial rewrite');
  await config.update('autoFormatOnOpen', true, target);

  // Both RC5-specific and ambiguous sources open as RC5 despite an RC4 default.
  await config.update('dialect', 'rc4', target);
  const modernJob = (await openJob('modern.spf', rc5.replace('MOVJ ', 'MOVJ    '))).document;
  await expectText(modernJob, rc5);
  await checkProviders(modernJob.uri, /P\[1\]/, '"ready"');
  await execute('siasunSpf.selectDialect', 'rc4');
  const numeric = text(modernJob);
  assert.match(numeric, /GOTO L1\nL1/);
  await execute('undo');
  await expectText(modernJob, rc5);
  await checkProviders(modernJob.uri, /P\[1\]/, '"ready"');
  await execute('redo');
  await expectText(modernJob, numeric);
  await checkProviders(modernJob.uri, /VJ=/, 'L1');
  await execute('siasunSpf.selectDialect', 'rc5');
  assert.equal(text(modernJob), rc5, 'An immediate switch back restores the original named target');
  await checkProviders(modernJob.uri, /P\[1\]/, '"ready"');
  const jump = new vscode.Position(2, 7);
  const refs = await execute('vscode.executeReferenceProvider', modernJob.uri, jump);
  assert.deepEqual(refs.map(ref => ref.range.start.line).sort(), [2, 3]);
  const rename = await execute('vscode.executeDocumentRenameProvider', modernJob.uri, jump, 'repeat');
  assert.equal(rename.size, 1);
  assert.ok(await vscode.workspace.applyEdit(rename));
  await expectText(modernJob, rc5.replaceAll('"ready"', '"repeat"'));
  await execute('undo');
  await expectText(modernJob, rc5);
  const shared = await openJob('shared.SPF', '  NOP\nEND');
  await expectText(shared.document, 'NOP\nEND');
  await replace(shared, rc4);
  await expectDiagnostics(shared.document, 'RC5');
  await config.update('dialect', 'rc5', target);

  const plain = vscode.Uri.file(path.join(folder, 'plain.txt'));
  await vscode.workspace.getConfiguration('files').update('associations', { 'plain.txt': 'plaintext' }, target);
  fs.writeFileSync(plain.fsPath, spaced);
  const ordinary = await vscode.workspace.openTextDocument(plain);
  assert.equal(ordinary.languageId, 'plaintext');
  await vscode.window.showTextDocument(ordinary);
  await execute('siasunSpf.selectDialect', 'rc5');
  assert.equal(text(ordinary), spaced);
  const siasun = await vscode.languages.setTextDocumentLanguage(ordinary, 'siasun-spf');
  await expectText(siasun, rc4);

  const legacy = 'NOP\nSET I1 0\nADD I1 1\nOUT OT#1=ON\nEND';
  const editor = await openJob('smoke.spf', legacy.replace('SET ', 'SET   '));
  const doc = editor.document;
  const uri = doc.uri;
  await expectText(doc, legacy);
  const version = doc.version;
  await execute('siasunSpf.selectDialect', 'rc4');
  assert.equal(doc.version, version);
  await execute('siasunSpf.selectDialect', 'rc5');
  const modern = text(doc);
  assert.match(modern, /^NOP\n(?:I\[1\] = 0|SET I\[1\] 0)\nI\[1\] = I\[1\] \+ 1\nOUT DO\[1\] 1\nEND$/);
  await execute('siasunSpf.selectDialect', 'rc4');
  assert.equal(text(doc), legacy);
  await execute('undo');
  await expectText(doc, modern);
  await execute('redo');
  await expectText(doc, legacy);

  await execute('siasunSpf.selectDialect', 'switchOnly');
  await expectDiagnostics(doc, 'RC5');
  assert.equal(text(doc), legacy);
  assert.equal(config.get('autoRewriteOnDialectChange'), true);
  await execute('siasunSpf.selectDialect', 'switchOnly');
  await expectDiagnostics(doc);

  // With rewriting disabled only the language features change.
  await config.update('autoRewriteOnDialectChange', false, target);
  await execute('siasunSpf.selectDialect', 'rc5');
  const errors = await expectDiagnostics(doc, 'RC5');
  assert.equal(errors[0].severity, vscode.DiagnosticSeverity.Error);
  assert.equal(text(doc), legacy);
  await config.update('autoRewriteOnDialectChange', true, target);
  await execute('siasunSpf.selectDialect', 'default');
  await replace(editor, rc5);
  await expectDiagnostics(doc);
  await checkProviders(uri, /P\[1\]/, '"ready"');
  const operands = async (line, column) => {
    const result = await execute('vscode.executeCompletionItemProvider', uri, new vscode.Position(line, column));
    return result.items.map(item => item.label.label ?? item.label);
  };
  assert.ok((await operands(1, 5)).includes('PR[]'));
  assert.ok((await operands(2, 6)).includes('"ready"'));
  const hints = await execute('vscode.executeSignatureHelpProvider', uri, new vscode.Position(1, 10));
  assert.match(hints.signatures[0].label, /V = speed.*ACC.*FINE/);
  assert.equal(hints.activeParameter, 1);
  await replace(editor, 'NOP\nCALL \nEND');
  const jobs = await operands(1, 5);
  for (const job of ['modern.spf', 'shared.SPF', 'export.txt', 'second.TXT']) {
    assert.ok(jobs.includes(job), 'Expected ' + job + ' among ' + jobs);
  }
  assert.ok(!jobs.includes('smoke.spf'), 'CALL must omit this file');
  await replace(editor, 'NOP\nGOTO "missing"\nEND');
  // The preceding incomplete CALL can still have an RC5 diagnostic in flight.
  const warnings = await expectDiagnostics(doc, 'RC5',
    problems => problems.some(problem => doc.getText(problem.range) === '"missing"'));
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].severity, vscode.DiagnosticSeverity.Warning);
  assert.equal(doc.getText(warnings[0].range), '"missing"');

  const options = { tabSize: 2, insertSpaces: true };
  await replace(editor, 'NOP\nI[1]=0\nIF I[1] == 0\nI[1]=I[1]+1\nENDIF\nEND');
  await expectDiagnostics(doc);
  await applyFormat(doc, options, doc.lineAt(3).range);
  const partial = 'NOP\nI[1]=0\nIF I[1] == 0\n  I[1] = I[1] + 1\nENDIF\nEND';
  assert.equal(text(doc), partial);
  await applyFormat(doc, options);
  assert.equal(text(doc), partial.replace('I[1]=0', 'I[1] = 0'));
  const again = await execute('vscode.executeFormatDocumentProvider', uri, options);
  assert.ok(!again?.length, 'Formatting a second time should produce no edits');

  const counter = [
    'NOP', 'SET I[1] 0', 'LABEL "loop"', '  ! Check the limit', '  IF I[1] >= 5 : GOTO "done"',
    '  I[1] = I[1] + 1', '  GOTO "loop"', 'LABEL "done"', '  ! Finished', '  PAUSE', 'END',
  ];
  await replace(editor, counter.map(line => line.trimStart()).join('\n'));
  await applyFormat(doc, options);
  assert.equal(text(doc), counter.join('\n'));

  // This workspace and profile are temporary. Exercise the actual save participant.
  await replace(editor, 'NOP\nI[1]=1\nEND');
  assert.ok(await doc.save());
  assert.equal(text(doc), 'NOP\nI[1]=1\nEND');
  const settings = vscode.workspace.getConfiguration('editor', doc);
  assert.equal(settings.get('detectIndentation'), false);
  assert.equal(editor.options.tabSize, 4);
  assert.equal(editor.options.insertSpaces, true);
  const completions = await execute('vscode.executeCompletionItemProvider', uri, new vscode.Position(1, 0));
  const loop = completions.items.find(item => (item.label.label ?? item.label) === 'WHILE');
  assert.ok(await editor.insertSnippet(loop.insertText, doc.lineAt(1).range));
  assert.equal(text(doc), 'NOP\nWHILE I[1] < 3\n    I[1] = I[1] + 1\nENDWHILE\nEND');
  await execute('leaveSnippet');
  const header = 'NOP\nIF I[1] == 1\nEND';
  async function enterAfterHeader() {
    await replace(editor, header);
    const end = doc.lineAt(1).range.end;
    editor.selection = new vscode.Selection(end, end);
    await execute('type', { text: '\n' });
  }
  assert.equal(config.get('autoCloseBlocks'), true);
  await enterAfterHeader();
  await expectText(doc, 'NOP\nIF I[1] == 1\n    \nENDIF\nEND');
  assert.ok(editor.selection.active.isEqual(new vscode.Position(2, 4)));
  await execute('undo');
  await expectText(doc, header);
  await config.update('autoCloseBlocks', false, target);
  await enterAfterHeader();
  assert.doesNotMatch(text(doc), /ENDIF/);
  await config.update('autoCloseBlocks', true, target);
  await settings.update('defaultFormatter', 'robot-tools.siasun-spf', target, true);
  await settings.update('formatOnSave', true, target, true);
  await replace(editor, 'NOP\nLABEL "start"\n  IF I[1] == 0\n\tI [ 1 ]=( 2+3 )*4  \nENDIF\nEND');
  assert.ok(await doc.save());
  assert.equal(fs.readFileSync(uri.fsPath, 'utf8').replaceAll('\r\n', '\n'),
    'NOP\nLABEL "start"\n    IF I[1] == 0\n        I[1] = (2 + 3) * 4\n    ENDIF\nEND');

  await replace(editor, rc5);
  await config.update('dialect', 'rc4', target);
  await expectDiagnostics(doc, 'RC4');
  assert.equal(text(doc), rc5);
  await config.update('diagnostics', false, target);
  await expectDiagnostics(doc);
  await config.update('diagnostics', true, target);
  await expectDiagnostics(doc, 'RC4');
  await replace(editor, rc4);
  await expectDiagnostics(doc);
  await checkProviders(uri, /VJ=/, 'L10');

  await execute('siasunSpf.newProgram');
  const untitled = vscode.window.activeTextEditor;
  const created = untitled.document;
  assert.ok(created.isUntitled);
  assert.equal(created.languageId, 'siasun-spf');
  assert.match(created.getText().trim(), /^NOP\r?\n[\s\S]*\nEND$/);
  // The starter retains its per-file RC4 override when the workspace changes.
  await config.update('dialect', 'rc5', target);
  await expectDiagnostics(doc, 'RC5');
  await replace(untitled, rc5);
  await expectDiagnostics(created, 'RC4');
  await replace(untitled, rc4);
  await expectDiagnostics(created);
  await checkProviders(created.uri, /VJ=/, 'L10');
  await replace(untitled, 'NOP\nIF THEN I1=1\nADD I1 2\nENDIF\nEND');
  await applyFormat(created, { tabSize: 4, insertSpaces: false });
  assert.equal(text(created), 'NOP\nIF THEN I1=1\n\tADD I1 2\nENDIF\nEND');
  assert.equal(config.get('backendUrl'), '');
  await execute('siasunSpf.openAssistant');
  assert.equal(text(created), 'NOP\nIF THEN I1=1\n\tADD I1 2\nENDIF\nEND');

  // A preview remains explicit even if automatic rewriting is disabled.
  await config.update('autoRewriteOnDialectChange', false, target);
  await vscode.window.showTextDocument(modernJob);
  const preview = async () => {
    await execute('siasunSpf.previewDialectConversion');
    const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
    assert.ok(tab.input instanceof vscode.TabInputTextDiff, tab.label);
    assert.equal(tab.input.modified.scheme, 'siasun-spf-conversion');
    assert.equal(text(await vscode.workspace.openTextDocument(tab.input.original)), rc5);
    assert.equal(text(await vscode.workspace.openTextDocument(tab.input.modified)), numeric);
    assert.equal(text(modernJob), rc5);
    return tab;
  };
  await vscode.window.tabGroups.close(await preview());
  await vscode.window.showTextDocument(modernJob);
  await checkProviders(modernJob.uri, /P\[1\]/, '"ready"');
  await preview();
  await execute('siasunSpf.applyDialectConversion');
  await expectText(modernJob, numeric);
  await checkProviders(modernJob.uri, /VJ=/, 'L1');
  await execute('undo');
  await expectText(modernJob, rc5);
  const stale = await preview();
  const change = new vscode.WorkspaceEdit();
  change.replace(modernJob.uri, modernJob.lineAt(1).range, 'PAUSE');
  assert.ok(await vscode.workspace.applyEdit(change));
  await execute('siasunSpf.applyDialectConversion');
  assert.equal(text(modernJob), rc5.replace(rc5.split('\n')[1], 'PAUSE'));
  await vscode.window.tabGroups.close(stale);
  const plusFile = vscode.Uri.file(path.join(folder, 'count.spfplus'));
  const authoring = 'ALIAS count = I[1]\nREPEAT 2\n    count += 1\nENDREPEAT';
  fs.writeFileSync(plusFile.fsPath, authoring);
  const plus = await vscode.workspace.openTextDocument(plusFile);
  await vscode.window.showTextDocument(plus);
  assert.equal(plus.languageId, 'siasun-spf-plus');
  const alias = await execute('vscode.executeDefinitionProvider', plusFile, new vscode.Position(2, 5));
  assert.equal((alias[0].range ?? alias[0].targetRange).start.line, 0);
  assert.equal(plus.getText(), authoring);
  const commands = await vscode.commands.getCommands();
  for (const id of ['siasunSpf.compilePlus', 'siasunSpf.inspectHosts', 'siasunSpf.runHosts',
    'siasunSpf.inspectLibraries', 'siasunSpf.checkLibraries', 'siasunSpf.runLibraries', 'siasunSpf.clearLibraries']) {
    assert.ok(commands.includes(id), id);
  }
  const taught = await openJob('taught.spf', '#JOB\n#INST\nNOP\nMOVJ P[1] V=20 ACC=30 FINE\nEND\n#PARAM\nP1=0');
  await expectText(taught.document, '#JOB\n#INST\nNOP\nMOVJ P[1] V = 20 ACC = 30 FINE\nEND\n#PARAM\nP1=0');
  const point = await execute('vscode.executeDefinitionProvider', taught.document.uri, new vscode.Position(3, 6));
  assert.equal((point[0].range ?? point[0].targetRange).start.line, 6);
  await checkHostProviders(folder, config);
  await require('./host-notebooks').checkNotebooks(folder, expectDiagnostics);
  fs.writeFileSync(path.join(root, 'passed'), '');
};
