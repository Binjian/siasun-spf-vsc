const assert = require('node:assert/strict');
const test = require('node:test');
const { TextDocument } = require('vscode-languageserver-textdocument');
const { registerGuidance } = require('../out/guidance');
const { leanSummary, runGuidanceTool, runEditorTool } = require('../out/editorTools');

class Range {
  constructor(start, end = start) {
    this.start = start;
    this.end = end;
    this.isEmpty = start.line === end.line && start.character === end.character;
  }
}

function client(source, line, plus = false) {
  const index = TextDocument.create('untitled:source', plus ? 'siasun-spf-plus' : 'siasun-spf', 1, source);
  const doc = {
    languageId: index.languageId, version: 1, uri: index.uri, eol: source.includes('\r') ? 2 : 1,
    getText: () => source, offsetAt: p => index.offsetAt(p), positionAt: n => index.positionAt(n),
    lineAt(i) {
      const text = source.split(/\r?\n/)[i];
      const range = new Range({ line: i, character: 0 }, { line: i, character: text.length });
      return { text, lineNumber: i, range };
    },
  };
  const commands = new Map();
  const state = {
    edits: [], dialogs: [], errors: [], warnings: [], sent: [], checked: [], labels: ['retry'], dialect: 'rc5',
    answer: 'Generate Preview', config: { scratchRegisters: [80] },
    reply: { source: 'I[1] = 0', jobs: {} },
    run: (name = 'generateBlock', args) => commands.get('siasunSpf.' + name)(args),
  };
  const editor = {
    document: doc, selection: new Range({ line, character: 0 }),
    edit: cb => { cb({ replace: (range, text) => state.edits.push({ range, text }) }); return true; },
  };
  class TabInputTextDiff {}
  const activeTabGroup = {};
  const vscode = {
    EndOfLine: { CRLF: 2 }, Uri: { parse: s => s }, ProgressLocation: {}, Range, TabInputTextDiff,
    CodeAction: class {}, CodeActionKind: { QuickFix: 'quickfix' },
    languages: { registerCodeActionsProvider: (_, provider) => { state.provider = provider; } },
    workspace: {
      isTrusted: true,
      getConfiguration: () => ({ get: (key, fallback) => state.config[key] ?? fallback }),
      registerTextDocumentContentProvider: (_, provider) => { state.providerText = provider; },
      onDidCloseTextDocument() {},
    },
    commands: {
      registerCommand: (key, fn) => commands.set(key, fn),
      executeCommand: (key, left, right, title) => {
        assert.equal(key, 'vscode.diff');
        state.title = title;
        state.preview = [left, right].map(uri => state.providerText.provideTextDocumentContent(uri));
        activeTabGroup.activeTab = { input: Object.assign(new TabInputTextDiff(), { modified: right }) };
      },
    },
    window: {
      activeTextEditor: editor, showTextDocument: () => editor,
      tabGroups: { activeTabGroup, close: () => { delete activeTabGroup.activeTab; } },
      showInputBox: options => options.value || 'Count 3 times by 2 in I[1]',
      showQuickPick: (_, options) => options.canPickMany ? state.include : state.dialect,
      showErrorMessage: e => state.errors.push(e),
      showWarningMessage: (msg, options) => {
        if (options?.modal) {
          state.dialogs.push({ msg, options });
          return state.answer;
        }
        state.warnings.push(msg);
      },
      withProgress: (_, run) => run({}, {
        onCancellationRequested: fn => { state.cancel = fn; return { dispose() {} }; },
      }),
    },
  };
  registerGuidance(vscode, { subscriptions: [] }, () => state.dialect,
    async (_, __, candidate) => ({ labels: state.labels, issue: candidate && state.issue }),
    async (_, payload, signal) => {
      state.sent.push(payload);
      state.during?.(signal);
      return state.reply;
    }, async (_, data) => { state.checked.push(data); return state.check ?? { diagnostics: [] }; },
    () => state.catalog, async (_, data) => { state.checked.push(data); return state.check ?? {}; });
  return Object.assign(state, { doc, editor, workspace: vscode.workspace });
}

test('comment prompts, approved profile, native validation and explicit single edit preserve CRLF and job data', async () => {
  const text = '#JOB\r\nNAME=工件\r\n#INST\r\nNOP\r\n  // Reset the count\r\nEND\r\n#PARAM\r\nP1=0';
  const app = client(text, 4);
  app.config.profiles = { rc5: { jobs: ['pick.spf'], frames: { TF: [1] } } };
  app.config.guidanceInventory = { rc5: { registers: [1], outputs: [4], procedures: ['bump'] } };
  app.reply.source += '\nI[1] = I[1] + 1\n';
  await app.run();
  assert.deepEqual(app.errors, []);
  const generated = '  I[1] = 0\r\n  I[1] = I[1] + 1';
  const merged = text.replace('  // Reset the count', generated);
  assert.deepEqual(app.preview, [text, merged]);
  assert.equal(app.sent[0].provider, 'offline');
  assert.equal('lean' in app.sent[0], false);
  assert.equal('attempts' in app.sent[0], false);
  assert.doesNotMatch(app.title, /Lean/);
  assert.equal(app.sent[0].prompt, 'Reset the count');
  assert.equal(app.sent[0].source, undefined);
  assert.equal(app.sent[0].fragment, true);
  assert.deepEqual(app.sent[0].labels, ['retry']);
  assert.deepEqual(app.sent[0].registers, [1]);
  assert.deepEqual(app.sent[0].outputs, [4]);
  assert.deepEqual(app.sent[0].procedures, ['bump']);
  assert.deepEqual(app.sent[0].job_names, ['pick.spf']);
  assert.equal(app.sent[0].profile.frames, undefined);
  assert.deepEqual(app.checked[0].profile.frames, { TF: [1] });
  assert.equal(app.checked[0].source, merged);
  assert.equal(app.edits.length, 0);
  await app.run('applyGuidance');
  assert.deepEqual(app.edits, [{ range: app.doc.lineAt(4).range, text: generated }]);
});

const matched = {
  matched: true, status: 'matched', states_checked: 4, reason: 'equal final registers',
  vm_registers: { 'I[1]': 0 }, lean_registers: { 'I[1]': 0 },
};

test('opt-in Lean checks apply to the isolated proposal alongside the full document check', async () => {
  const setting = require('../package.json').contributes.configuration.properties['siasunSpf.guidanceLean'];
  assert.equal(setting.default, false);
  assert.equal(setting.scope, 'machine');
  const app = client('NOP\nEND', 1);
  app.config.guidanceLean = true;
  app.reply.lean = matched;
  await app.run();
  assert.match(app.dialogs[0].options.detail, /proposed block alone/);
  assert.match(app.dialogs[0].options.detail, /No network request/);
  assert.equal(app.sent[0].lean, true);
  assert.equal(app.sent[0].attempts, 1);
  assert.equal(app.checked[0].source, 'NOP\nI[1] = 0\nEND');
  assert.match(app.title, /Lean matched proposal · 4 states/);
  assert.equal(app.edits.length, 0);
  await app.run('applyGuidance');
  assert.equal(app.edits.length, 1);

  const repair = client('I[1] =', 0, true);
  repair.config.guidanceLean = true;
  repair.reply.lean = matched;
  await repair.run('repairBlock');
  assert.equal(repair.sent[0].lean, true);
  assert.equal(repair.sent[0].action, 'repair');
  assert.equal(repair.checked[0].mode, 'compile');
  assert.match(repair.title, /Lean matched proposal/);
  repair.config.guidanceLean = false;
  await repair.run('applyGuidance');
  assert.equal(repair.edits.length, 0);
  assert.match(repair.warnings[0], /changed/);
});

test('missing, inconclusive or contradictory Lean evidence prevents preview and application', async () => {
  for (const lean of [
    undefined, {}, { ...matched, status: 'unsupported' }, { ...matched, matched: 'true' },
    { ...matched, states_checked: 0 }, { ...matched, states_checked: 1.5 },
    { ...matched, vm_registers: undefined }, { ...matched, lean_registers: { 'I[1]': 1 } },
    { ...matched, counterexample: {} }, { matched: false, status: 'unavailable', reason: 'missing checker' },
    { matched: false, status: 'inconclusive', reason: 'timeout' },
  ]) {
    const app = client('NOP\nEND', 1);
    app.config.guidanceLean = true;
    app.reply.lean = lean;
    await app.run();
    await app.run('applyGuidance');
    assert.equal(app.preview, undefined);
    assert.equal(app.checked.length, 0);
    assert.equal(app.edits.length, 0);
    assert.match(app.errors[0], /Lean/);
  }
});

test('a Lean counterexample identifies the differing register and suggests a regression check', async () => {
  const app = client('NOP\nI[1] =\nEND', 1);
  app.config.guidanceLean = true;
  app.reply.lean = {
    matched: false, status: 'mismatch', reason: 'different final registers',
    counterexample: { differences: { 'I[1]': { vm: 7, lean: 0 } }, assertions: ['%assert I[1] == 0'] },
  };
  await app.run('repairBlock');
  assert.equal(app.preview, undefined);
  assert.match(app.errors[0], /I\[1\] had VM 7 and Lean 0/);
  assert.match(app.errors[0], /%assert I\[1\] == 0/);
});

test('model retries with Lean feedback require explicit consent', async t => {
  const old = process.env.SPF_GUIDANCE_URL;
  t.after(() => {
    if (old === undefined) delete process.env.SPF_GUIDANCE_URL;
    else process.env.SPF_GUIDANCE_URL = old;
  });
  process.env.SPF_GUIDANCE_URL = 'http://localhost:8181';
  const app = client('NOP\nEND', 1);
  app.config.guidanceLean = true;
  app.config.guidanceProvider = 'llamacpp';
  app.answer = undefined;
  await app.run();
  assert.match(app.dialogs[0].msg, /localhost:8181/);
  assert.match(app.dialogs[0].options.detail, /two model requests.*register differences/);
  assert.doesNotMatch(app.dialogs[0].options.detail, /runnable repair source/);
  await app.run('repairBlock');
  assert.match(app.dialogs[1].options.detail, /runnable repair source before the first request/);
  assert.match(app.dialogs[1].options.detail, /case index and up to eight VM and Lean register differences/);
  assert.equal(app.sent.length, 0);
  app.answer = 'Generate Preview';
  app.reply.lean = matched;
  await app.run();
  assert.equal(app.sent[0].attempts, 2);
  assert.equal(app.sent[0].lean, true);
});

test('Quick Fix scopes repair to source lines and refuses a stale diagnostic', async () => {
  const app = client('NOP\nLABEL "retry"\nGOTO "rety"\nEND', 1);
  app.reply.source = 'GOTO "retry"';
  const [fix] = app.provider.provideCodeActions(app.doc, app.doc.lineAt(2).range, {
    diagnostics: [{ source: 'SIASUN RC5' }],
  });
  const [anchor] = fix.command.arguments;
  await app.run('repairBlock', anchor);
  assert.equal(app.sent[0].action, 'repair');
  assert.equal(app.sent[0].source, 'GOTO "rety"');
  assert.match(app.dialogs[0].options.detail, /GOTO "rety"/);
  app.doc.version++;
  await app.run('repairBlock', anchor);
  await app.run('applyGuidance');
  assert.equal(app.sent.length, 1);
  assert.equal(app.edits.length, 0);
  assert.match(app.warnings[0], /changed/);
});

test('SPF+ validation compiles the merged source and checks settings again before apply', async () => {
  const app = client('REPEAT 2\nI[1] += 1\nENDREPEAT', 1, true);
  app.dialect = 'rc4';
  app.editor.selection = app.doc.lineAt(1).range;
  await app.run();
  assert.equal(app.checked[0].mode, 'compile');
  assert.equal(app.sent[0].language, 'plus');
  assert.equal(app.sent[0].dialect, 'rc4');
  assert.deepEqual(app.sent[0].scratch, [80]);
  app.config.scratchRegisters = [88];
  await app.run('applyGuidance');
  assert.equal(app.edits.length, 0);
  assert.match(app.warnings[0], /changed/);
});

test('library guidance shares only selected names after consent and checks the merged source locally', async () => {
  const app = client('IMPORT LIBRARY geometry\n// sample', 1, true);
  app.catalog = { geometry: { language: 'c', link: 'static', functions: {} },
    secretSDK: { language: 'rust', link: 'dynamic', functions: {} } };
  app.config.guidanceInventory = { rc5: { realRegisters: [3], libraryLocals: ['point'] } };
  app.reply.source = 'IMPORT LIBRARY geometry\nR[3] = geometry.gain(1.0, TRUE)';
  await app.run();
  assert.equal(app.sent.length, 0);
  app.include = ['geometry'];
  app.answer = undefined;
  await app.run();
  assert.equal(app.sent.length, 0);
  assert.match(app.dialogs[0].options.detail, /geometry/);
  assert.doesNotMatch(app.dialogs[0].options.detail, /secretSDK/);
  app.answer = 'Generate Preview';
  await app.run();
  assert.deepEqual(app.sent[0].libraries, { geometry: app.catalog.geometry });
  assert.deepEqual(app.sent[0].real_registers, [3]);
  assert.deepEqual(app.sent[0].library_locals, ['point']);
  assert.equal(app.sent[0].allow, undefined);
  assert.equal(app.checked[0].mode, 'check-libraries');
  assert.equal(app.checked[0].source, app.reply.source);
  assert.equal(app.checked[0].libraries, app.catalog);
  app.catalog = undefined;
  await app.run('applyGuidance');
  assert.equal(app.edits.length, 0);
  assert.match(app.warnings[0], /changed/);
});

test('declining SDK metadata still checks a draft locally and never silently drops Lean verification', async () => {
  const app = client('// prompt', 0, true);
  app.catalog = { core: { language: 'c', link: 'dynamic', functions: {} } };
  app.include = [];
  app.check = { error: 'Unknown library function.' };
  await app.run();
  assert.equal(app.sent[0].libraries, undefined);
  assert.match(app.errors[0], /Unknown library/);
  assert.equal(app.preview, undefined);
  app.include = ['core'];
  app.config.guidanceLean = true;
  await app.run();
  assert.equal(app.sent.length, 1);
  assert.match(app.errors[1], /Lean/);
});

test('untrusted, declined, cancelled, out-of-bounds and invalid proposals do not become previews', async () => {
  const app = client('NOP\nEND', 1);
  app.workspace.isTrusted = false;
  await app.run();
  app.workspace.isTrusted = true;
  app.answer = undefined;
  await app.run();
  assert.equal(app.sent.length, 0);
  app.answer = 'Generate Preview';
  app.during = signal => { app.cancel(); assert.ok(signal.aborted); };
  await app.run();
  assert.equal(app.checked.length, 0);
  app.during = undefined;
  app.issue = 'Duplicate label';
  await app.run();
  assert.match(app.errors.pop(), /Duplicate label/);
  app.issue = undefined;
  app.check = { error: 'Bad profile' };
  await app.run();
  assert.equal(app.checked[0].source, 'NOP\nI[1] = 0\nEND');
  assert.match(app.errors.pop(), /Bad profile/);
  assert.equal(app.preview, undefined);
  const metadata = client('#JOB\n#INST\nNOP\nEND\n#PARAM\nP1=0', 5);
  await metadata.run();
  assert.match(metadata.errors[0], /instruction lines/);
  assert.equal(metadata.sent.length, 0);
});

test('isolated Python CLI and Python checker agree on offline proposals in each dialect', {
  skip: !process.env.SPF_GUIDANCE_TEST_PYTHON,
}, async () => {
  const python = process.env.SPF_GUIDANCE_TEST_PYTHON;
  const signal = new AbortController().signal;
  for (const dialect of ['rc4', 'rc5']) {
    const request = { dialect, action: 'generate', provider: 'offline', scratch: [80], format: 'plan',
      prompt: 'Count 3 times by 2 in I[1]' };
    const plus = await runGuidanceTool(python, { ...request, language: 'plus' }, signal);
    const compiled = await runEditorTool(python, { ...request, mode: 'compile', source: plus.source });
    const native = await runGuidanceTool(python, { ...request, language: 'native' }, signal);
    assert.equal(native.source, compiled.main);
    const reviewed = await runEditorTool(python, { ...request, mode: 'check', source: native.source });
    assert.deepEqual(reviewed.diagnostics, []);
  }
  await assert.rejects(runGuidanceTool(python, { action: 'bad' }, signal), /action/i);
});

test('isolated Python CLI checks a standalone proposal with the native Lean checker', {
  skip: !process.env.SPF_GUIDANCE_LEAN_TEST_PYTHON,
}, async () => {
  const python = process.env.SPF_GUIDANCE_LEAN_TEST_PYTHON;
  const signal = new AbortController().signal;
  for (const dialect of ['rc4', 'rc5']) {
    const request = { dialect, action: 'generate', provider: 'offline', format: 'plan', language: 'native',
      fragment: true, prompt: 'Set I[1] to 7', lean: true, attempts: 1 };
    const result = await runGuidanceTool(python, request, signal);
    assert.match(leanSummary(result.lean), /Lean matched proposal/);
    assert.equal(result.lean.lean_registers[dialect === 'rc4' ? 'I1' : 'I[1]'], 7);
    const prompt = JSON.stringify({ steps: [{ op: 'out', output: 1, value: 1 }] });
    await assert.rejects(runGuidanceTool(python, { ...request, outputs: [1], prompt }, signal), /Lean/);
  }
});
