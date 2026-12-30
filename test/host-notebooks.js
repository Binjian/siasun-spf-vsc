const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const vscode = require('vscode');

const execute = vscode.commands.executeCommand;

function data(cell) {
  const items = cell.outputs.flatMap(o => o.items);
  const item = items.find(i => i.mime === 'application/json');
  assert.ok(item, JSON.stringify(items.map(i => [i.mime, Buffer.from(i.data).toString()])));
  return JSON.parse(Buffer.from(item.data).toString());
}

async function run(book, start, end = start + 1, last = end - 1) {
  console.log('SPF notebook', book.uri.path, start, end);
  const cell = book.cellAt(last);
  const previous = cell.executionSummary?.timing?.endTime;
  await execute('notebook.cell.execute', { ranges: [{ start, end }], document: book.uri });
  const deadline = Date.now() + 35000;
  while (Date.now() < deadline) {
    const ended = cell.executionSummary?.timing?.endTime;
    if (ended && ended !== previous) return cell;
    await delay(75);
  }
  assert.fail('Notebook execution timed out: ' + JSON.stringify([book.uri, cell.index, cell.executionSummary, cell.outputs]));
}

async function open(folder, dialect, sources) {
  const file = vscode.Uri.file(path.join(folder, dialect + '.ipynb'));
  fs.writeFileSync(file.fsPath, JSON.stringify({
    nbformat: 4, nbformat_minor: 5,
    metadata: {
      kernelspec: { name: 'siasun-spf-' + dialect, display_name: 'SIASUN SPF ' + dialect.toUpperCase(), language: 'spf' },
      language_info: { name: 'spf', version: dialect },
    },
    cells: sources.map((source, i) => ({
      cell_type: 'code', source: [source], metadata: {}, id: 'test' + i, outputs: [], execution_count: null,
    })),
  }));
  const book = await vscode.workspace.openNotebookDocument(file);
  await vscode.window.showNotebookDocument(book, { preview: false });
  return book;
}

// Exercise the installed extension's actual review, fingerprints and kernel.
// Substitute only dialog answers in this isolated extension-host test process.
async function checkNative(book, dialect, manifest) {
  const extension = vscode.extensions.getExtension('robot-tools.siasun-spf');
  const filename = path.join(extension.extensionPath, 'out/notebookAccess.js');
  const loaded = Object.keys(require.cache).find(k => k.toLowerCase() === filename.toLowerCase());
  assert.ok(loaded, 'Notebook permissions module not loaded in ' + extension.extensionPath);
  const access = require.cache[loaded].exports;
  const original = access.reviewAccess;
  const register = i => dialect === 'rc4' ? 'I' + i : 'I[' + i + ']';
  try {
    assert.equal((await run(book, 8)).executionSummary.success, false);
    assert.equal((await run(book, 9)).executionSummary.success, false);
    for (const link of ['static', 'dynamic']) {
      let approved = false;
      const window = {
        showOpenDialog: async () => [vscode.Uri.file(manifest)],
        showQuickPick: async items => typeof items[0] !== 'string' ? items[1] : items.includes('static') ? link : items,
        showWarningMessage: async (_, options, button) => {
          if (button === 'Start Fresh Session') {
            assert.ok(options.modal && options.detail.includes(vscode.Uri.file(manifest).fsPath));
            approved = true;
          }
          return button;
        },
      };
      access.reviewAccess = (api, ...args) => original({ workspace: api.workspace, window }, ...args);
      console.log('Configuring', dialect, link);
      await execute('siasunSpf.configureNotebook');
      assert.ok(approved);
      const result = data(await run(book, 8));
      assert.equal(result.registers[register(6)], 45);
      const trace = await execute('siasunSpf.showTrace');
      const calls = trace.trace.filter(row => row.op === 'host_call');
      assert.deepEqual(calls.map(row => row.language), ['c', 'cpp', 'rust']);
      assert.ok(calls.every(row => row.link === link));
      const hosted = data(await run(book, 9));
      assert.deepEqual([1, 2, 3, 4].map(i => hosted.registers[register(i)]), [10, 20, 19, 18]);
      const recorded = await execute('siasunSpf.showTrace');
      assert.deepEqual(recorded.trace.filter(row => row.op === 'host_call').map(row => row.language),
        ['python', 'rust', 'c', 'cpp']);
      assert.ok(!JSON.stringify(book.metadata).includes('manifest'));
      await execute('siasunSpf.restartNotebook');
      assert.equal((await run(book, 9)).executionSummary.success, false);
    }
  } finally {
    access.reviewAccess = original;
  }
}

exports.checkNotebooks = async function checkNotebooks(folder, diagnostics) {
  const config = vscode.workspace.getConfiguration('siasunSpf');
  for (const dialect of ['rc4', 'rc5']) {
    await config.update('dialect', dialect, vscode.ConfigurationTarget.Workspace);
    const rc4 = dialect === 'rc4';
    const name = rc4 ? 'I1' : 'I[1]';
    const assign = rc4 ? 'SET I1 5' : 'I[1] = 5';
    for (const [language, content, prefix] of [
      ['siasun-spf', 'NOP\n' + assign + '\nEND', '%%program\n'],
      ['siasun-spf-plus', 'I[1] = 4', '%%plus\n'],
    ]) {
      const source = await vscode.workspace.openTextDocument({ language, content });
      await vscode.window.showTextDocument(source);
      await execute('siasunSpf.toNotebook');
      const created = vscode.window.activeNotebookEditor.notebook;
      assert.equal(created.metadata.metadata.kernelspec.name, 'siasun-spf-' + dialect);
      assert.equal(created.cellAt(0).document.getText().replaceAll('\r\n', '\n'), prefix + content);
      assert.equal(created.cellAt(0).outputs.length, 0);
      await execute('siasunSpf.fromNotebook');
      const exported = vscode.window.activeTextEditor.document;
      assert.notEqual(exported, source);
      assert.equal(exported.languageId, language);
      assert.equal(exported.getText().replaceAll('\r\n', '\n'), content);
    }
    const manifest = process.env.SPF_PARAMETER_DEMO_SDK;
    const book = await open(folder, dialect, [
      assign, rc4 ? 'INC I1' : 'I[1] = I[1] + 1', '%registers', '%trace', 'BAD_SPF', assign, '%registers',
      '%%generate\nSet ' + name + ' to 2',
      ...(manifest ? [
        '%%plus --libraries\n' + fs.readFileSync(path.join(path.dirname(manifest), 'program.spfplus'), 'utf8'),
        [
          '%%plus --hosted',
          'HOST PYTHON twice(x: INT) -> INT\n    return x * 2\nENDHOST',
          'HOST RUST shift(x: INT) -> INT\n    x + 10\nENDHOST',
          'HOST C adjust(x: INT) -> INT\n    return x - 1;\nENDHOST',
          'HOST CPP limit(x: INT) -> INT\n    return std::clamp(x, 0, 18);\nENDHOST',
          'I[1] = twice(5)', 'I[2] = shift(I[1])', 'I[3] = adjust(I[2])', 'I[4] = limit(I[3])',
        ].join('\n'),
      ] : []),
    ]);
    assert.equal(book.cellAt(0).document.languageId, 'spf');
    await diagnostics(book.cellAt(4).document, dialect.toUpperCase());
    await diagnostics(book.cellAt(0).document);
    const result = await execute('vscode.executeCompletionItemProvider', book.cellAt(3).document.uri, new vscode.Position(0, 3));
    assert.ok(result.items.some(item => (item.label.label ?? item.label) === '%trace'));
    assert.equal(book.isDirty, false);
    assert.ok(book.getCells().every(cell => !cell.outputs.length));
    if (!process.env.SPF_NOTEBOOK_TEST_PYTHON) continue;
    await execute('notebook.selectKernel', { id: 'siasunSpf.' + dialect, extension: 'robot-tools.siasun-spf' });
    assert.equal(data(await run(book, 0, 3)).registers[name], 6);
    assert.equal(book.cellAt(0).executionSummary.executionOrder, 1);
    assert.ok(book.cellAt(0).outputs[0].items.some(i => i.mime === 'text/html'));
    assert.ok(data(await run(book, 3)).trace.length);
    const live = await execute('vscode.executeHoverProvider', book.cellAt(1).document.uri,
      new vscode.Position(0, rc4 ? 5 : 1));
    const values = live.flatMap(h => h.contents.map(c => c.value ?? c));
    assert.match(values.join(' '), /Live.*register.*6/);
    const registers = await execute('siasunSpf.showRegisters');
    assert.equal(registers.registers[name], 6);
    const trace = await execute('siasunSpf.showTrace');
    assert.ok(trace.trace.some(step => step.line === 1));
    const step = await execute('siasunSpf.traceNext');
    assert.equal(step.step, 1);
    await execute('siasunSpf.traceNext');
    assert.equal((await execute('siasunSpf.tracePrevious')).step, 1);
    assert.equal((await execute('siasunSpf.showRegisters')).registers[name], 6);
    assert.equal((await run(book, 4, 6, 4)).executionSummary.success, false);
    assert.equal(book.cellAt(5).outputs.length, 0);
    assert.equal(data(await run(book, 6)).registers[name], 6);
    await execute('siasunSpf.restartNotebook');
    assert.deepEqual(data(await run(book, 6)).registers, {});
    if (process.env.SPF_GUIDANCE_TEST_PYTHON) {
      const guidance = data(await run(book, 7));
      assert.equal(guidance.provider, 'offline');
      await execute('siasunSpf.copyNotebookDraft');
      const draft = book.cellAt(book.cellCount - 1);
      assert.equal(draft.document.getText().trim(), guidance.source.trim());
      assert.equal(draft.outputs.length, 0);
      assert.deepEqual((await execute('siasunSpf.showRegisters')).registers, {});
    }
    if (manifest) await checkNative(book, dialect, manifest);
  }
};
