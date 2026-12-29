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

async function replace(editor, source) {
  const doc = editor.document;
  const range = new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length));
  assert.ok(await editor.edit(edit => edit.replace(range, source)));
}

async function expectDiagnostics(doc, dialect) {
  const deadline = Date.now() + 10000;
  do {
    const problems = vscode.languages.getDiagnostics(doc.uri);
    if (dialect ? problems.length && problems.every(p => p.source === 'SIASUN ' + dialect) : !problems.length) {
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
  assert.equal(vscode.workspace.workspaceFolders[0].uri.fsPath, folder);
  const uri = vscode.Uri.file(path.join(folder, 'smoke.spf'));
  const rc4 = 'NOP\nMOVJ P1 VJ=20 ACC=50 CNT=0\nGOTO L10\nL10\nEND';
  const rc5 = 'NOP\nMOVJ P[1] V = 20 ACC = 50 FINE\nGOTO "ready"\nLABEL "ready"\nEND';
  // Open a text export first so it must activate SPF support on its own.
  for (const name of ['export.txt', 'second.TXT']) {
    const file = vscode.Uri.file(path.join(folder, name));
    fs.writeFileSync(file.fsPath, rc4);
    const job = await vscode.workspace.openTextDocument(file);
    assert.equal(job.languageId, 'siasun-spf', name);
    await expectDiagnostics(job, 'RC5');
  }

  fs.writeFileSync(uri.fsPath, rc4);
  const doc = await vscode.workspace.openTextDocument(uri);
  const editor = await vscode.window.showTextDocument(doc);
  assert.equal(doc.languageId, 'siasun-spf');
  const config = vscode.workspace.getConfiguration('siasunSpf', uri);
  assert.equal(config.get('dialect'), 'rc5');

  // Each clean result must follow a positive diagnostic, even with debounced checks.
  const errors = await expectDiagnostics(doc, 'RC5');
  assert.equal(errors[0].severity, vscode.DiagnosticSeverity.Error);
  await replace(editor, rc5);
  await expectDiagnostics(doc);
  await checkProviders(uri, /P\[1\]/, '"ready"');
  await replace(editor, 'NOP\nGOTO "missing"\nEND');
  const warnings = await expectDiagnostics(doc, 'RC5');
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
  fs.writeFileSync(path.join(root, 'passed'), '');
};
