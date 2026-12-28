const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { Sidebar, registerReviews, registerSidebar } = require('../out/sidebar');
const { WorkspaceClient } = require('../out/workspaces');

function conversation(t) {
  const account = {
    user_id: 'operator', expires_at: '2031-01-01T12:00:00Z',
    capabilities: ['knowledge_base', 'coding', 'program_rag', 'coding_analysis'],
    limits: { per_minute: 10, per_day: 100, concurrent: 2 },
  };
  const state = {
    url: 'https://example.invalid/vscode/v1', account, calls: [], messages: [], dialogs: [], programs: [],
    source: { dialect: 'rc4', selection: 'SET I1 42' },
    choice: 'Send Prompt Only', token: 'secret-fixture',
    send: (action, options) => state.panel.receive({ action, ...options }),
    view: () => state.messages.at(-1),
    async connect() { await state.send('ready'); await state.send('connect'); },
  };
  const vscode = {
    env: { language: 'en' },
    workspace: {
      isTrusted: true,
      getConfiguration: () => ({ get: () => state.url }),
    },
    window: {
      showQuickPick: items => {
        state.categories = items;
        return items.find(item => item.key === state.category);
      },
      showWarningMessage: (message, options, ...choices) => {
        state.dialogs.push({ message, options, choices });
        return state.choice;
      },
    },
    commands: { executeCommand: (...args) => state.calls.push(args) },
  };
  state.vscode = vscode;
  const secrets = { get: id => {
    state.calls.push(['secret', id]);
    return state.token;
  } };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    state.calls.push(['account', url]);
    assert.equal(options.headers.Authorization, 'Bearer ' + state.token);
    return Response.json(account);
  });
  state.turn = {
    id: 'turn-1', prompt: 'Question', dialect: 'rc4', status: 'Complete',
    text: 'Answer', sources: ['manual'], programs: [],
  };
  const methods = {
    create: (_mode, title) => ({ id: 'session-1', title }),
    stream: (_mode, _id, _input, update) => { update('In progress'); return state.turn; },
    history: (_mode, cursor) => ({
      sessions: [{ id: cursor ? 'session-2' : 'session-1', title: cursor ? 'Next' : 'First' }],
      nextCursor: cursor ? undefined : 'opaque-cursor',
    }),
    read: () => [state.turn],
    remove: () => {},
    categories: () => ({ NA: 'No category', welding: 'Welding' }),
  };
  state.methods = methods;
  for (const name of Object.keys(methods)) {
    t.mock.method(WorkspaceClient.prototype, name, function (...args) {
      state.calls.push([name, ...args]);
      return methods[name](...args);
    });
  }
  state.panel = new Sidebar(vscode, secrets, () => state.source, data => state.messages.push(data),
    (dialect, content) => state.programs.push({ dialect, content }),
    (source, annotated) => { state.comparison = { source, annotated }; });
  return state;
}

test('the bundled webview permits only a nonce script and local styles, never server HTML', () => {
  const noop = () => ({ dispose() {} });
  const webview = {
    asWebviewUri: name => name, cspSource: 'https://*.vscode-cdn.net', onDidReceiveMessage: noop,
  };
  const extensionUri = path.join(__dirname, '..');
  registerSidebar({
    commands: { registerCommand: noop }, Uri: { joinPath: path.join },
    workspace: {
      onDidGrantWorkspaceTrust: noop, onDidChangeConfiguration: noop,
      registerTextDocumentContentProvider: noop, onDidCloseTextDocument: noop,
    },
    window: {
      registerWebviewViewProvider(id, provider) {
        assert.equal(id, 'siasunSpf.assistant');
        provider.resolveWebviewView({ webview, onDidDispose: noop });
      },
    },
  }, {
    extensionUri, subscriptions: [], asAbsolutePath: name => path.join(extensionUri, name),
    secrets: { onDidChange: noop },
  }, () => ({ dialect: 'rc5' }));
  assert.deepEqual(webview.options.localResourceRoots, [path.join(extensionUri, 'media')]);
  const { html } = webview;
  const nonce = html.match(/script-src 'nonce-([^']+)'/)[1];
  assert.ok(html.includes('nonce="' + nonce + '"'));
  assert.match(html, /default-src 'none'/);
  assert.doesNotMatch(html, /\{\{|unsafe-inline|connect-src/);
  const js = fs.readFileSync(path.join(extensionUri, 'media/sidebar.js'), 'utf8');
  assert.doesNotMatch(js, /innerHTML|eval\(|fetch\(|localStorage|XMLHttpRequest/);
});

test('only a complete validated program can open, using host source and dialect', async t => {
  const app = conversation(t);
  await app.connect();
  await app.send('mode', { mode: 'generic' });
  const open = { index: 0, program: 0, code: 'forged', dialect: 'rc5' };
  app.turn.programs = [{ code: 'NOP\nEND', warnings: ['Check I/O'] }];
  app.turn.status = 'Partial';
  await app.send('send', { prompt: 'Draft', dialect: 'rc4' });
  await app.send('open', open);
  assert.deepEqual(app.programs, []);
  await app.send('new');
  app.turn.status = 'Complete';
  await app.send('send', { prompt: 'Draft', dialect: 'rc4' });
  assert.equal(app.calls.at(-1)[1], 'generic');
  assert.deepEqual(app.view().turns[0].programs[0].warnings, ['Check I/O']);
  await app.send('open', open);
  assert.deepEqual(app.programs, [{ dialect: 'rc4', content: 'NOP\nEND' }]);
});

test('template selection only offers concrete categories and resumes the original saved request', async t => {
  const app = conversation(t);
  await app.connect();
  await app.send('mode', { mode: 'template' });
  await app.send('send', { prompt: 'Create a program', dialect: 'rc4' });
  assert.deepEqual(app.categories.map(item => item.key), ['welding']);
  assert.ok(!app.calls.some(([name]) => name === 'create'));
  app.category = 'welding';
  app.turn.status = 'AwaitingSelection';
  await app.send('history');
  await app.send('load', { index: 0 });
  await app.send('mode', { mode: 'analysis' });
  await app.send('mode', { mode: 'template' });
  assert.equal(app.view().turns[0].status, 'AwaitingSelection');
  app.turn = { ...app.turn, status: 'Complete', text: 'Template', programs: [{ code: 'NOP\nEND', warnings: [] }] };
  await app.send('send', { prompt: 'Replaced', dialect: 'rc5', turnId: 'forged' });
  assert.equal(app.messages.find(m => m.type === 'submitted').prompt, undefined);
  assert.deepEqual(app.calls.at(-1).slice(0, 4), ['stream', 'template', 'session-1', {
    prompt: 'Question', dialect: 'rc4', category: 'welding', turnId: 'turn-1', language: 'en',
  }]);
  assert.equal(app.view().turns.length, 1);
  assert.equal(app.view().turns[0].text, 'Template');
  await app.send('open', { index: 0, program: 0 });
  assert.deepEqual(app.programs, [{ dialect: 'rc4', content: 'NOP\nEND' }]);
});

test('connecting opens the previewed tab only when allowed by the account', async t => {
  const app = conversation(t);
  app.vscode.env.language = 'zh-cn';
  await app.send('ready');
  assert.equal(app.view().language, 'zh-cn');
  await app.send('connect', { mode: 'analysis', tab: 'analysis' });
  assert.deepEqual(app.view().modes.map(m => m.id), ['general', 'generic', 'template', 'analysis']);
  assert.equal(app.view().mode, 'analysis');
  app.account.capabilities = ['coding', 'program_rag'];
  await app.send('connect', { mode: 'analysis' });
  assert.deepEqual(app.view().modes.map(m => m.id), ['generic', 'template']);
  assert.equal(app.view().mode, 'generic');
  await app.send('mode', { mode: 'analysis' });
  assert.equal(app.view().mode, 'generic');
});

test('each tab restores its own conversation, dialect and history until an account reset', async t => {
  const app = conversation(t);
  await app.connect();
  await app.send('send', { prompt: 'Question', dialect: 'rc4' });
  await app.send('history');
  await app.send('mode', { mode: 'generic' });
  assert.equal(app.view().historyOpen, false);
  assert.deepEqual(app.view().sessions, []);
  assert.equal(app.view().clearPrompt, false);
  app.turn = { ...app.turn, dialect: 'rc5', prompt: 'Draft' };
  await app.send('send', { prompt: 'Draft', dialect: 'rc5' });
  await app.send('mode', { mode: 'generic' });
  await app.send('new', { tab: 'general' });
  assert.equal(app.view().title, 'Draft');
  await app.send('mode', { mode: 'general' });
  assert.deepEqual(app.view().sessions, ['First']);
  assert.equal(app.view().turns[0].prompt, 'Question');
  await app.send('history');
  app.choice = 'Delete';
  await app.send('delete', { index: 0 });
  assert.deepEqual(app.view().turns, []);
  await app.send('mode', { mode: 'generic' });
  assert.equal(app.view().dialect, 'rc5');
  assert.equal(app.view().turns[0].prompt, 'Draft');
  app.choice = 'Send Prompt Only';
  await app.send('send', { prompt: 'Continue', dialect: 'rc5' });
  assert.equal(app.calls.filter(([method]) => method === 'create').length, 2);
  assert.equal(app.view().turns.length, 2);
  await app.send('mode', { mode: 'general' });
  await app.send('connect');
  await app.send('mode', { mode: 'generic' });
  assert.deepEqual(app.view().turns, []);
  assert.equal(app.view().dialect, 'rc4');
});

test('confirmed streams advance independently, restore progress and stop only in the intended tab', async t => {
  const app = conversation(t);
  await app.connect();
  const streams = {};
  app.methods.stream = (mode, _id, { prompt, dialect }, update) => new Promise(resolve => {
    streams[mode] = { update, finish: () => resolve({ ...app.turn, prompt, dialect }) };
  });
  t.after(() => { for (const stream of Object.values(streams)) stream.finish(); });
  const general = app.send('send', { prompt: 'Question', dialect: 'rc4' });
  await app.send('mode', { mode: 'generic' }); // Confirmation is still pending.
  assert.equal(app.view().mode, 'general');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(app.view(), { type: 'submitted', mode: 'general', prompt: 'Question', dialect: 'rc4' });
  await app.send('mode', { mode: 'generic' });
  assert.equal(app.view().busy, false);
  assert.deepEqual(app.view().busyModes, ['general']);
  const generic = app.send('send', { prompt: 'Draft', dialect: 'rc5' });
  await new Promise(resolve => setImmediate(resolve));
  streams.generic.update('Validating');
  streams.general.update('Answer so far');
  assert.deepEqual(app.view(), { type: 'progress', text: 'Validating' });
  await app.send('mode', { mode: 'general' });
  assert.equal(app.view().busy, true);
  assert.deepEqual(app.view().busyModes, ['general', 'generic']);
  assert.deepEqual(app.view().submitted, { dialect: 'rc4', prompt: 'Question' });
  assert.equal(app.view().progress, 'Answer so far');
  await app.send('stop', { tab: 'generic' });
  streams.general.update('Still streaming');
  assert.equal(app.view().text, 'Still streaming');
  await app.send('stop', { tab: 'general' });
  await app.send('mode', { mode: 'template' });
  streams.generic.finish();
  await generic;
  assert.deepEqual(app.view(), { type: 'settled', mode: 'generic', clearPrompt: true });
  streams.general.finish();
  await general;
  assert.deepEqual(app.view(), { type: 'settled', mode: 'general', clearPrompt: false });
  await app.send('mode', { mode: 'general' });
  assert.match(app.view().error, /cancelled/);
  assert.deepEqual(app.view().turns, []);
  await app.send('mode', { mode: 'generic' });
  assert.equal(app.view().turns[0].prompt, 'Draft');
  assert.equal(app.view().error, undefined);
  assert.deepEqual(app.view().busyModes, []);
});

test('no network until connected, no legacy or restricted sessions, no webview access to credentials', async t => {
  const app = conversation(t);
  await app.send('ready');
  await app.send('history');
  await app.send('arbitrary.command');
  assert.deepEqual(app.calls, []);
  app.vscode.workspace.isTrusted = false;
  app.panel.reset();
  await app.send('connect');
  await app.send('setApiKey');
  assert.deepEqual(app.calls, []);
  app.vscode.workspace.isTrusted = true;
  const personal = app.url;
  app.url = 'https://example.invalid/legacy';
  app.panel.reset();
  await app.send('connect');
  assert.deepEqual(app.calls, []);
  await app.send('ask');
  assert.deepEqual(app.calls.pop(), ['siasunSpf.ask']);
  app.url = personal;
  app.panel.reset();
  await app.send('connect');
  assert.equal(app.view().account.userId, 'operator');
  assert.equal(app.view().account.limits.per_day, 100);
  assert.equal(app.view().dialect, 'rc4');
  assert.ok(!JSON.stringify(app.messages).includes(app.token));
  app.panel.secretChanged('siasunSpf.apiKey:' + personal);
  assert.equal(app.view().account, undefined);
  app.token = undefined;
  await app.send('connect');
  assert.match(app.view().error, /Set a personal/);
});

test('send requires consent and streams into host-owned conversations, history and deletion', async t => {
  const app = conversation(t);
  await app.connect();
  const input = { prompt: 'Question', dialect: 'rc4', session: 'attacker', selection: 'injected' };
  app.choice = undefined;
  await app.send('send', input);
  assert.ok(!app.calls.some(([name]) => name === 'create'));
  assert.ok(!app.messages.some(m => m.type === 'submitted'));
  app.choice = 'Include Selection';
  await app.send('send', input);
  assert.equal(app.dialogs.at(-1).options.modal, true);
  assert.ok(app.dialogs.at(-1).message.includes(app.url));
  const stream = app.calls.at(-1);
  assert.equal(stream[0], 'stream');
  assert.equal(stream[2], 'session-1');
  assert.equal(stream[3].prompt, 'Question\n\nSelected SPF source:\nSET I1 42');
  assert.equal(app.messages.at(-3).prompt, stream[3].prompt);
  assert.equal(app.messages.at(-2).text, 'In progress');
  assert.deepEqual(app.view().turns[0].sources, ['manual']);
  await app.send('new');
  assert.equal(app.view().turns.length, 0);
  await app.send('history');
  await app.send('more');
  assert.deepEqual(app.view().sessions, ['First', 'Next']);
  assert.deepEqual(app.calls.at(-1), ['history', 'general', 'opaque-cursor']);
  await app.send('load', { index: 1, id: 'unsafe' });
  assert.deepEqual(app.calls.at(-1), ['read', 'general', 'session-2']);
  await app.send('send', input);
  assert.equal(app.calls.at(-1)[2], 'session-2');
  await app.send('history');
  await app.send('delete', { index: 0 });
  assert.ok(!app.calls.some(([name]) => name === 'remove'));
  app.choice = 'Delete';
  await app.send('delete', { index: 0 });
  assert.deepEqual(app.calls.at(-1), ['remove', 'general', 'session-1']);
  assert.ok(!JSON.stringify(app.messages).includes('opaque-cursor'));
});

test('cancellation and changes of account discard late data', async t => {
  const app = conversation(t);
  await app.connect();
  for (const action of ['stop', 'rotate']) {
    app.methods.stream = async (_mode, _session, _input, update) => {
      if (action === 'stop') await app.send('stop');
      else {
        await app.send('mode', { mode: 'generic' });
        app.panel.secretChanged('siasunSpf.apiKey:' + app.url);
      }
      update('Late data');
      return app.turn;
    };
    await app.send('send', { prompt: 'Question', dialect: 'rc4' });
    assert.equal(app.view().turns.length, 0);
    assert.deepEqual(app.view().busyModes, []);
    assert.ok(!JSON.stringify(app.messages).includes('Late data'));
    if (action === 'stop') assert.match(app.view().error, /cancelled/);
    else assert.equal(app.view().account, undefined);
  }
});

test('analysis requires an explicit source choice and uses the confirmed snapshot without file metadata', async t => {
  const app = conversation(t);
  await app.connect();
  await app.send('mode', { mode: 'analysis' });
  const input = { prompt: 'fake webview source', dialect: 'rc4' };
  await app.send('send', input);
  assert.match(app.view().error, /Open an SPF file/);
  let file = 'NOP\nSET I1 42\nEND';
  app.source.document = { fileName: '/private/work/test.spf', getText: () => file };
  app.choice = undefined;
  await app.send('send', input);
  assert.ok(!app.calls.some(([name]) => name === 'create'));
  assert.deepEqual(app.dialogs.at(-1).choices, ['Send Selection', 'Send Active File']);
  assert.ok(app.dialogs.at(-1).message.includes(app.url));
  assert.ok(!app.dialogs.at(-1).options.detail.includes('/private/'));
  app.turn = { ...app.turn, prompt: app.source.selection, original: app.source.selection, annotated: '// Counter\nSET I1 42' };
  app.choice = 'Send Selection';
  await app.send('send', input);
  assert.equal(app.calls.at(-1)[1], 'analysis');
  assert.equal(app.calls.at(-1)[3].prompt, app.source.selection);
  assert.equal(app.messages.find(m => m.type === 'submitted').prompt, app.source.selection);
  assert.ok(!JSON.stringify(app.calls).includes('test.spf'));
  assert.ok(!JSON.stringify(app.messages).includes('// Counter'));
  assert.ok(app.view().turns[0].canCompare);
  await app.send('compare', { index: 0, annotated: 'fake webview source' });
  assert.deepEqual(app.comparison, { source: app.source.selection, annotated: app.turn.annotated });
  const original = file;
  app.vscode.window.showWarningMessage = () => { file = 'Changed'; return 'Send Active File'; };
  app.turn = { ...app.turn, status: 'Partial' };
  await app.send('send', input);
  assert.equal(app.calls.at(-1)[3].prompt, original);
  assert.ok(!app.view().turns[1].canCompare);
  app.comparison = undefined;
  await app.send('compare', { index: 1 });
  assert.equal(app.comparison, undefined);
  app.source.selection = '';
  file = 'x'.repeat(32001);
  await app.send('send', input);
  assert.match(app.view().error, /32,000/);
});

test('review diffs use read-only virtual documents with disposable source snapshots', async () => {
  let read, close, args;
  const compare = registerReviews({
    workspace: {
      registerTextDocumentContentProvider: (_scheme, provider) => { read = provider.provideTextDocumentContent; },
      onDidCloseTextDocument: handler => { close = handler; },
    },
    commands: { executeCommand: (...command) => { args = command; } },
    Uri: { parse: value => value },
  }, { subscriptions: [] });
  await compare('Confirmed', '// Comment\nConfirmed');
  const [command, left, right] = args;
  assert.equal(command, 'vscode.diff');
  assert.match(left, /^siasun-spf-review:\//);
  assert.match(right, /^siasun-spf-review:\//);
  assert.ok(!left.includes('Confirmed'));
  assert.equal(read(left), 'Confirmed');
  assert.equal(read(right), '// Comment\nConfirmed');
  close({ uri: left });
  close({ uri: right });
  assert.equal(read(left), undefined);
  assert.equal(read(right), undefined);
});
