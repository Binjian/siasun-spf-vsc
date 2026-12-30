const assert = require('node:assert/strict');
const test = require('node:test');
const { registerHostCommands } = require('../out/hostCommands');

const tags = ['python', 'rust', 'c', 'cpp'];
const source = [
  'HOST PYTHON twice(x: INT) -> INT', '    return 2 * x  # 🤖 工位', 'ENDHOST',
  'HOST RUST more(x: INT) -> INT', '    x + 1', 'ENDHOST',
  'HOST C less(x: INT) -> INT', '    return x - 1;', 'ENDHOST',
  'HOST C++ clamp(x: INT) -> INT', '    return x;', 'ENDHOST',
  'count = twice(8)', 'count = more(count)', 'count = less(count)', 'count = clamp(count)',
].join('\r\n');

function client(dialect = 'rc5') {
  const destination = dialect === 'rc5' ? 'I[1]' : 'I1';
  const functions = ['twice', 'more', 'less', 'clamp'].map((name, i) => ({
    name, language: tags[i], parameters: ['x'], line: 2 + 3 * i,
  }));
  const calls = functions.map((fn, i) => ({
    name: fn.name, destination, job: i === 3 ? 'tick_1' : '', arguments: [i ? destination : 8], line: 13 + i,
  }));
  const values = [8, 16, 17, 16, 16];
  const trace = calls.map((call, i) => ({
    ...call, language: tags[i], arguments: [values[i]], result: values[i + 1],
  }));
  const config = {
    profiles: { rc4: { aliases: { count: 'I1' } }, rc5: { aliases: { count: 'I[1]' } } },
    scratchRegisters: [87, 88], pythonPath: '/opt/tools/python',
  };
  class Range {
    constructor(line, character, endLine, end) {
      this.start = { line, character };
      this.end = { line: endLine, character: end };
    }
  }
  const lines = source.split('\r\n');
  const doc = {
    version: 1, languageId: 'siasun-spf-plus', uri: 'file:///work/cell.spfplus',
    fileName: '/work/cell.spfplus', lineCount: lines.length,
    getText: () => source,
    lineAt: i => ({ text: lines[i], range: new Range(i, 0, i, lines[i].length) }),
  };
  const commands = new Map();
  const diagnostics = new Map();
  const context = { subscriptions: [] };
  const state = {
    doc, config, diagnostics, requests: [], dialogs: [], errors: [], output: [], progress: [], messages: [],
    inspect: { functions, calls, scratch_used: [87] },
    run: { functions, calls, scratch_used: [87], trace, steps: 10, event_count: 2, registers: { [destination]: 16 } },
    target: dialect, answer: 'Run Once',
    command: (name = 'runHosts', ...args) => commands.get('siasunSpf.' + name)(...args),
    dispose: () => context.subscriptions.forEach(item => item?.dispose?.()),
  };
  const vscode = {
    commands: { registerCommand: (key, handler) => commands.set(key, handler) },
    ProgressLocation: { Notification: 15 }, Range,
    DiagnosticSeverity: { Error: 0 },
    Diagnostic: class {
      constructor(range, message, severity) { Object.assign(this, { range, message, severity }); }
    },
    languages: { createDiagnosticCollection: () => diagnostics },
    workspace: {
      isTrusted: true,
      getConfiguration: (section, uri) => {
        assert.equal(section, 'siasunSpf');
        assert.equal(uri, doc.uri);
        return { get: key => config[key] };
      },
      onDidChangeConfiguration: cb => { state.changeConfig = cb; },
      onDidChangeTextDocument: cb => { state.edit = cb; },
      onDidCloseTextDocument: cb => { state.close = cb; },
    },
    window: {
      activeTextEditor: { document: doc },
      onDidChangeActiveTextEditor: cb => { state.switchEditor = cb; },
      createOutputChannel: name => ({
        appendLine: line => state.output.push(line),
        show: preserveFocus => { state.shown = { name, preserveFocus }; },
      }),
      showErrorMessage: msg => state.errors.push(msg),
      showInformationMessage: (msg, action) => { state.messages.push(msg); return state.trace ? action : undefined; },
      showWarningMessage: (msg, options, action) => {
        state.dialogs.push({ msg, options, action });
        state.confirming?.();
        return state.answer;
      },
      showQuickPick(items) {
        if (typeof items[0] === 'string') {
          state.targets = items;
          state.picking?.();
          return state.target;
        }
        state.choices = items;
        state.jumping?.();
        return items.at(-1);
      },
      showTextDocument(document, { selection }) { state.jump = { document, selection }; },
      withProgress(options, callback) {
        state.progress.push(options);
        return callback({}, {
          isCancellationRequested: state.cancelled,
          onCancellationRequested(fn) {
            state.cancel = fn;
            return { dispose: () => { delete state.cancel; } };
          },
        });
      },
    },
  };
  registerHostCommands(vscode, context, async (python, request, signal) => {
    state.requests.push({ python, request, signal });
    await state.during?.(request.mode, signal);
    return request.mode === 'inspect-hosts' ? state.inspect : state.run;
  });
  return Object.assign(state, { window: vscode.window, workspace: vscode.workspace });
}

test('manifest limits both palette and context commands to trusted SPF+ editors', () => {
  const { commands, menus } = require('../package.json').contributes;
  for (const command of ['siasunSpf.inspectHosts', 'siasunSpf.runHosts']) {
    const { enablement } = commands.find(item => item.command === command);
    assert.equal(enablement, 'editorLangId == siasun-spf-plus && isWorkspaceTrusted');
    for (const menu of ['commandPalette', 'editor/context']) {
      assert.equal(menus[menu].find(item => item.command === command).when, enablement);
    }
  }
});

for (const dialect of ['rc4', 'rc5']) {
  test(dialect + ' inspection shows signatures, scratch registers and symbolic calls without running guests', async () => {
    const app = client(dialect);
    await app.command('inspectHosts');
    assert.deepEqual(app.errors, []);
    assert.deepEqual(app.targets, ['rc4', 'rc5']);
    assert.equal(app.requests.length, 1);
    assert.equal(app.requests[0].python, app.config.pythonPath);
    assert.deepEqual(app.requests[0].request, {
      mode: 'inspect-hosts', source, dialect, profile: app.config.profiles[dialect], scratch: [87, 88],
    });
    assert.equal(app.dialogs.length, 0);
    assert.deepEqual(app.shown, { name: 'SIASUN SPF+ Hosts', preserveFocus: true });
    assert.match(app.output[0], /Python twice\(x: INT\) → INT · body line 2/);
    assert.match(app.output[0], /Line 16 · tick_1/);
    assert.match(app.output[0], /Scratch registers used · 87/);
    assert.doesNotMatch(app.output[0], /return 2|Offline VM/);
    assert.equal(app.messages.length, 0);
  });

  test(dialect + ' runs only after fresh consent and offers navigable concrete execution results', async () => {
    const app = client(dialect);
    app.trace = true;
    await app.command();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(app.errors, []);
    const [inspect, run] = app.requests;
    assert.equal(inspect.request.mode, 'inspect-hosts');
    assert.equal(inspect.request.allow, undefined);
    assert.deepEqual(run.request, { ...inspect.request, mode: 'run-hosts', allow: tags });
    assert.equal(run.python, app.config.pythonPath);
    assert.ok(app.progress.every(p => p.cancellable && p.location === 15));
    assert.equal(app.progress.length, 2);
    const [{ msg, options, action }] = app.dialogs;
    assert.equal(action, 'Run Once');
    assert.equal(options.modal, true);
    assert.match(msg, /Python, Rust, C, C\+\+/);
    assert.ok(msg.includes(dialect.toUpperCase()));
    assert.ok(options.detail.includes(app.doc.fileName));
    assert.match(options.detail, /unsandboxed.*account privileges/);
    assert.match(app.output[0], /#2 · Line 14.*more\(16\) → 17 · Rust/);
    assert.match(app.output[0], /Registers · I.* = 16/);
    assert.match(app.output[0], /10 steps · 2 virtual robot events/);
    assert.match(app.choices.at(-1).label, /Line 16 · tick_1.*clamp\(16\) → 16 · C\+\+/);
    assert.deepEqual(app.jump, { document: app.doc, selection: app.doc.lineAt(15).range });
    app.answer = undefined;
    await app.command('runHosts', { allow: tags, approved: true });
    assert.equal(app.dialogs.length, 2);
    assert.equal(app.requests.length, 3);
    assert.equal(app.output.length, 1);
  });
}

test('restricted workspaces, non-SPF+ files, cancelled target choices and declined dialogs fail closed', async () => {
  const app = client();
  app.workspace.isTrusted = false;
  await app.command();
  await app.command('inspectHosts');
  app.workspace.isTrusted = true;
  app.doc.languageId = 'siasun-spf';
  await app.command();
  assert.equal(app.targets, undefined);
  app.doc.languageId = 'siasun-spf-plus';
  app.target = undefined;
  await app.command();
  app.target = 'rc5';
  app.cancelled = true;
  await app.command();
  assert.equal(app.requests.length, 0);
  app.cancelled = false;
  app.answer = 'Proceed';
  await app.command();
  assert.equal(app.dialogs.length, 1);
  assert.equal(app.requests.length, 1);
  assert.equal(app.output.length, 0);
});

test('the approved source, editor, profile and interpreter must stay unchanged through both prompts', async () => {
  for (const stage of ['picking', 'confirming']) {
    for (const change of [
      app => app.doc.version++, app => { app.doc.isClosed = true; },
      app => { app.workspace.isTrusted = false; },
      app => { app.window.activeTextEditor = { document: app.doc }; },
      app => { app.config.pythonPath = 'other'; },
      app => app.config.scratchRegisters.push(77),
      app => { app.config.profiles.rc5.aliases.count = 'I[2]'; },
    ]) {
      const app = client();
      app[stage] = () => change(app);
      await app.command();
      assert.equal(app.requests.length, stage === 'picking' ? 0 : 1);
      assert.deepEqual(app.output, []);
    }
  }
});

test('a run grants only the inspected languages and drops results after a version change', async () => {
  const app = client();
  const [first] = app.inspect.functions;
  app.inspect.functions = [first, { ...first, name: 'again' }];
  app.during = mode => { if (mode === 'run-hosts') app.doc.version++; };
  await app.command('runHosts', { allow: tags });
  assert.deepEqual(app.requests[1].request.allow, ['python']);
  assert.deepEqual(app.output, []);
  assert.deepEqual(app.messages, []);
});

test('cancellation, editor changes and disposal abort in-flight work and suppress late responses', async () => {
  for (const stage of ['inspect-hosts', 'run-hosts']) {
    for (const cancel of [
      app => app.cancel(), app => app.switchEditor(), app => app.close(app.doc),
      app => app.edit({ document: app.doc, contentChanges: [{}] }), app => app.dispose(),
      app => app.changeConfig({ affectsConfiguration: key => key === 'siasunSpf' }),
    ]) {
      const app = client();
      app.during = mode => { if (mode === stage) cancel(app); };
      await app.command();
      assert.equal(app.requests.length, stage === 'inspect-hosts' ? 1 : 2);
      assert.equal(app.requests.at(-1).signal.aborted, true);
      assert.deepEqual(app.output, []);
      assert.deepEqual(app.errors, []);
      assert.equal(app.diagnostics.size, 0);
    }
  }
});

test('mapped guest failures and UTF-8 byte columns appear in Problems until the document changes', async () => {
  const app = client();
  const row = app.doc.lineAt(1);
  const character = row.text.indexOf('工');
  const column = Buffer.byteLength(row.text.slice(0, character)) + 1;
  app.inspect = { error: 'Bad argument', line: 2, column };
  await app.command();
  const [issue] = app.diagnostics.get(app.doc.uri);
  assert.equal(issue.severity, 0);
  assert.deepEqual(issue.range.start, { line: 1, character });
  assert.match(issue.source, /SIASUN SPF\+ Hosts.*RC5/);
  assert.equal(app.dialogs.length, 0);
  app.edit({ document: app.doc, contentChanges: [{}] });
  assert.equal(app.diagnostics.size, 0);

  const failed = client('rc4');
  failed.run = { error: 'SPF line 13: python twice: ValueError', line: 2 };
  await failed.command();
  assert.deepEqual(failed.diagnostics.get(failed.doc.uri)[0].range, failed.doc.lineAt(1).range);
  assert.match(failed.errors[0], /ValueError/);
  assert.equal(failed.output.length, 0);
  failed.changeConfig({ affectsConfiguration: () => true });
  assert.equal(failed.diagnostics.size, 0);
});

test('unknown languages, empty programs, worker errors and stale trace selections are never treated as runs', async () => {
  for (const functions of [[], [{ language: 'other' }]]) {
    const app = client();
    app.inspect.functions = functions;
    await app.command();
    assert.equal(app.requests.length, 1);
    assert.equal(app.dialogs.length, 0);
    assert.match(app.errors[0], /HOST/);
  }
  const failed = client();
  failed.during = () => { throw new Error('Python unavailable'); };
  await failed.command();
  assert.match(failed.errors[0], /Python unavailable/);
  assert.equal(failed.diagnostics.size, 0);

  const stale = client();
  stale.trace = true;
  stale.jumping = () => stale.doc.version++;
  await stale.command();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(stale.jump, undefined);
});
