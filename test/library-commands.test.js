const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { registerLibraryCommands } = require('../out/libraryCommands');

function client(t, target = 'rc5', link = 'dynamic') {
  const uri = { scheme: 'file', fsPath: path.resolve('sdk', 'libraries.toml') };
  const text = 'IMPORT LIBRARY geometry\nI1 = geometry.twice(4)';
  const doc = {
    uri: 'untitled:example', languageId: 'siasun-spf-plus', version: 1, fileName: 'example.spfplus',
    lineCount: 2, getText: () => text, lineAt: i => ({ text: text.split('\n')[i], range: { line: i } }),
  };
  const libraries = Object.fromEntries(['geometry', 'other'].map(name => [name, {
    language: 'c', link, functions: { twice: { parameters: ['x'], input_types: [], result_type: null } },
  }]));
  const commands = new Map();
  const state = {
    requests: [], errors: [], warnings: [], refreshes: 0, output: [], dialogs: 0, diagnostics: new Map(),
    files: [path.resolve('sdk', 'extensionless'), path.resolve('sdk', 'include')],
    report: { libraries, imports: ['geometry'], fingerprint: 'approved' },
    command: task => commands.get('siasunSpf.' + task + 'Libraries')(),
    config: { pythonPath: 'python', scratchRegisters: [72], profiles: { [target]: { aliases: {} } } },
  };
  const window = {
    activeTextEditor: { document: doc },
    createOutputChannel: () => ({ appendLine: msg => state.output.push(msg), show() {} }),
    onDidChangeActiveTextEditor: fn => { state.switch = fn; },
    showOpenDialog: () => { state.dialogs++; return [uri]; },
    showQuickPick: items => items.includes(target) ? target : link,
    showErrorMessage: msg => state.errors.push(msg),
    showInformationMessage: msg => { state.success = msg; },
    showWarningMessage: (message, details, action) => {
      state.warnings.push({ message, details, action });
      state.confirm?.(action);
      return state.deny === action ? undefined : action;
    },
    withProgress: (_, handler) => handler({}, {
      onCancellationRequested(fn) { state.cancel = fn; return { dispose() {} }; },
    }),
  };
  const workspace = {
    isTrusted: true, getConfiguration: () => ({ get: key => state.config[key] }),
    onDidCloseTextDocument: fn => { state.close = () => fn(doc); },
    onDidChangeTextDocument: fn => { state.edit = (document = doc) => { doc.version++; fn({ document, contentChanges: [1] }); }; },
    onDidChangeConfiguration: fn => { state.settings = () => fn({ affectsConfiguration: () => true }); },
    createFileSystemWatcher: () => {
      const watcher = {
        onDidCreate(fn) { this.create = fn; },
        onDidDelete(fn) { this.delete = fn; },
        onDidChange(fn) { this.change = fn; },
        dispose() { this.disposed = true; },
      };
      return state.watcher = watcher;
    },
  };
  const vscode = {
    RelativePattern: class {}, ProgressLocation: { Notification: 15 },
    Diagnostic: class { constructor(range, message) { Object.assign(this, { range, message }); } },
    DiagnosticSeverity: { Error: 0 },
    commands: { registerCommand: (name, handler) => commands.set(name, handler) },
    languages: { createDiagnosticCollection: () => state.diagnostics }, window, workspace,
  };
  const context = { subscriptions: [] };
  const review = registerLibraryCommands(vscode, context, () => { state.refreshes++; }, async (python, payload, signal) => {
    state.requests.push(payload);
    assert.equal(python, state.config.pythonPath);
    assert.equal(payload.dialect, target);
    assert.equal(payload.source, text);
    assert.deepEqual(payload.scratch, [72]);
    assert.deepEqual(payload.profile, { aliases: {} });
    state.during?.(payload.mode, signal);
    if (payload.mode === 'check-libraries') return {};
    if (payload.mode === 'inspect-libraries') return { ...state.report, files: state.files };
    if (state.changedDuringRun) return { error: 'SDK changed. Inspect again.' };
    return state.result ?? { registers: { I1: 8 }, steps: 3, trace: [
      { line: 2, name: 'geometry.twice', destination: 'I1', arguments: [4], result: 8 },
    ] };
  });
  t.after(() => context.subscriptions.forEach(s => s?.dispose?.()));
  return Object.assign(state, { current: () => review.current(doc), workspace, doc, uri, review });
}

test('library commands are restricted to trusted SPF+ documents', async t => {
  const { menus, commands } = require('../package.json').contributes;
  const state = client(t);
  state.workspace.isTrusted = false;
  for (const task of ['inspect', 'check', 'run', 'clear']) {
    const command = 'siasunSpf.' + task + 'Libraries';
    const expected = 'editorLangId == siasun-spf-plus && isWorkspaceTrusted';
    assert.equal(commands.find(item => item.command === command).enablement, expected);
    for (const menu of ['commandPalette', 'editor/context']) {
      assert.equal(menus[menu].find(item => item.command === command).when, expected);
    }
    await state.command(task);
  }
  assert.equal(state.dialogs, 0);
  assert.deepEqual(state.requests, []);
  state.workspace.isTrusted = true;
  state.doc.languageId = 'siasun-spf';
  await state.command('run');
  assert.equal(state.dialogs, 0);
});

for (const dialect of ['rc4', 'rc5']) for (const link of ['static', 'dynamic']) {
  test(dialect + ' ' + link + ' keeps inert signatures scoped to one document and rechecks without the SDK', async t => {
    const state = client(t, dialect, link);
    await state.command('inspect');
    assert.equal(state.requests.length, 1);
    assert.equal(state.requests[0].link, link);
    assert.equal(state.requests[0].manifest, state.uri.fsPath);
    assert.equal(state.requests[0].allow, undefined);
    assert.equal(state.warnings[0].details.modal, true);
    assert.ok(state.warnings[0].details.detail.includes(state.uri.fsPath));
    assert.match(state.output[0], /geometry.twice\(x: INT\) → INT/);
    assert.equal(state.current(), state.report.libraries);
    assert.equal(state.review.current({ ...state.doc }), undefined);
    state.edit();
    assert.equal(state.requests.length, 1);
    await state.command('check');
    assert.equal(state.requests[1].libraries, state.report.libraries);
    assert.equal(state.requests[1].manifest, undefined);
    assert.equal(state.requests[1].allow, undefined);
    assert.match(state.success, /match/);
    await state.command('clear');
    assert.ok(state.watcher.disposed);
    assert.equal(state.current(), undefined);
    await state.command('check');
    assert.equal(state.requests.length, 2);
    assert.match(state.errors[0], /Inspect/);
  });

  test(dialect + ' ' + link + ' re-inspects and asks for exact SDK approvals on every run', async t => {
    const state = client(t, dialect, link);
    for (let i = 0; i < 2; i++) {
      await state.command('run');
      const [inspect, run] = state.requests.slice(i * 2);
      assert.deepEqual(run, { ...inspect, mode: 'run-libraries', allow: ['geometry'], fingerprint: 'approved' });
      assert.match(state.warnings[2 * i + 1].details.detail, /Libraries · geometry\n/);
      assert.ok(state.warnings[2 * i + 1].details.detail.includes(state.files[0]));
      assert.match(state.output.at(-1), /Line 2 · I1 = geometry.twice\(4\) → 8/);
    }
    assert.deepEqual(state.errors, []);
  });
}

test('run output separates input snapshots from named INOUT updates and scalar results', async t => {
  const state = client(t);
  state.result = { registers: { I1: 4, I2: 5, I3: 6, I4: 15 }, steps: 6, trace: [
    { line: 5, name: 'geometry.adjust', destination: 'I4', arguments: ['轴', [1, 2, 3]], result: 15,
      inout: { values: [4, 5, 6] } },
  ] };
  await state.command('run');
  assert.ok(state.output.at(-1).includes('I4 = geometry.adjust("轴", [1,2,3]) → 15 · INOUT {"values":[4,5,6]}'));
});

test('an incomplete buffer gets signatures and source diagnostics but cannot execute', async t => {
  const state = client(t);
  Object.assign(state.report, { error: 'Invalid operand', line: 2 });
  await state.command('run');
  assert.equal(state.current(), state.report.libraries);
  assert.equal(state.diagnostics.get(state.doc.uri)[0].range.line, 1);
  assert.equal(state.requests.length, 1);
  state.edit();
  assert.equal(state.diagnostics.size, 0);
});

test('late inspections and mid-approval edits, settings, SDK and trust changes never run native code', async t => {
  for (const deny of ['Inspect Headers', 'Run Once']) {
    const state = client(t);
    state.deny = deny;
    await state.command('run');
    assert.equal(state.requests.length, deny === 'Inspect Headers' ? 0 : 1);
  }
  for (const event of ['edit', 'switch', 'close', 'settings', 'sdk', 'trust', 'cancel']) {
    for (const phase of ['result', 'approval']) {
      if (event === 'cancel' && phase === 'approval') continue;
      const state = client(t);
      const change = () => {
        if (event === 'sdk') state.watcher.change({ fsPath: path.resolve('sdk', 'api.h') });
        else if (event === 'trust') state.workspace.isTrusted = false;
        else state[event]();
      };
      if (phase === 'result') state.during = change;
      else state.confirm = action => { if (action === 'Run Once') change(); };
      await state.command('run');
      assert.equal(state.requests.length, 1, event + ' · ' + phase);
      if (phase === 'result') assert.equal(state.current(), undefined);
    }
  }
});

test('SDK invalidation includes deleted manifests, selected files and included headers', async t => {
  const state = client(t);
  for (const [event, file] of [['delete', state.uri.fsPath], ['change', state.files[0]],
    ['create', path.join(state.files[1], 'config')]]) {
    await state.command('inspect');
    state.watcher[event]({ fsPath: file });
    assert.equal(state.current(), undefined);
    assert.ok(state.watcher.disposed);
  }
  await state.command('inspect');
  const stale = state.watcher;
  await state.command('inspect');
  stale.change(state.uri);
  assert.ok(state.current());
  state.edit({ uri: state.uri });
  assert.equal(state.current(), undefined);
  state.changedDuringRun = true;
  await state.command('run');
  assert.match(state.errors.at(-1), /SDK changed/);
  assert.equal(state.current(), undefined);
});
