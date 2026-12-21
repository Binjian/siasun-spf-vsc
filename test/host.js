const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const vscode = require('vscode');

exports.run = async function run() {
  const root = process.env.SPF_TEST_ROOT;
  const folder = path.join(root, 'jobs');
  assert.equal(vscode.workspace.workspaceFolders[0].uri.fsPath, folder);
  const uri = vscode.Uri.file(path.join(folder, 'smoke.spf'));
  const rc4 = 'NOP\nMOVJ P1 VJ=20 ACC=50 CNT=0\nEND';
  const rc5 = 'NOP\nMOVJ P[1] V = 20 ACC = 50 FINE\nGOTO "ready"\nLABEL "ready"\nEND';
  fs.writeFileSync(uri.fsPath, rc4);
  const doc = await vscode.workspace.openTextDocument(uri);
  const editor = await vscode.window.showTextDocument(doc);
  assert.equal(doc.languageId, 'siasun-spf');
  const config = vscode.workspace.getConfiguration('siasunSpf', uri);
  assert.equal(config.get('dialect'), 'rc5');

  async function expectDiagnostics(expected) {
    const deadline = Date.now() + 10000;
    do {
      const problems = vscode.languages.getDiagnostics(uri);
      if ((problems.length > 0) === expected) return;
      await delay(50);
    } while (Date.now() < deadline);
    assert.fail(`Expected diagnostics=${expected}, got ${JSON.stringify(vscode.languages.getDiagnostics(uri))}`);
  }

  async function replace(text) {
    const range = new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length));
    assert.ok(await editor.edit(edit => edit.replace(range, text)));
    await expectDiagnostics(false);
  }

  const execute = vscode.commands.executeCommand;
  async function checkCompletion(pattern) {
    const result = await execute('vscode.executeCompletionItemProvider', uri, new vscode.Position(1, 3));
    const item = result.items.find(i => (i.label.label ?? i.label) === 'MOVJ');
    assert.ok(item, 'MOVJ completion is missing');
    assert.match(item.insertText.value, pattern);
  }

  // Each clean result must follow a positive diagnostic, even with debounced checks.
  await expectDiagnostics(true);
  await replace(rc5);
  await checkCompletion(/P\[1\]/);
  const hovers = await execute('vscode.executeHoverProvider', uri, new vscode.Position(1, 2));
  assert.match(hovers.flatMap(hover => hover.contents.map(c => c.value ?? c)).join(' '), /joint/i);
  const targets = await execute('vscode.executeDefinitionProvider', uri, new vscode.Position(2, 7));
  assert.ok(targets.some(t => (t.range ?? t.targetRange).start.line === 3));

  const outline = await execute('vscode.executeDocumentSymbolProvider', uri);
  assert.ok(outline.some(symbol => symbol.name.includes('ready')));

  await config.update('dialect', 'rc4', vscode.ConfigurationTarget.Workspace);
  await expectDiagnostics(true);
  assert.equal(doc.getText().replaceAll('\r\n', '\n'), rc5);
  await config.update('diagnostics', false, vscode.ConfigurationTarget.Workspace);
  await expectDiagnostics(false);
  await config.update('diagnostics', true, vscode.ConfigurationTarget.Workspace);
  await expectDiagnostics(true);
  await replace(rc4);
  await checkCompletion(/VJ=/);

  await execute('siasunSpf.newProgram');
  const created = vscode.window.activeTextEditor.document;
  assert.ok(created.isUntitled);
  assert.equal(created.languageId, 'siasun-spf');
  assert.match(created.getText().trim(), /^NOP\r?\n[\s\S]*\nEND$/);
  fs.writeFileSync(path.join(root, 'passed'), '');
};
