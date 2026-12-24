const assert = require('node:assert/strict');
const test = require('node:test');
const { registerAssistant } = require('../out/assistant');

function editor(t) {
  const handlers = {};
  const credentials = new Map();
  const state = {
    url: 'https://example.invalid/api', selection: 'SET I1 42', choice: 'Send Prompt Only',
    answers: [], errors: [], dialogs: [], requests: [], notices: [],
    run: id => handlers['siasunSpf.' + id](),
  };
  const vscode = {
    ProgressLocation: {}, ViewColumn: {},
    commands: { registerCommand: (id, run) => { handlers[id] = run; } },
    workspace: {
      isTrusted: true, getConfiguration: () => ({ get: () => state.url }),
      onDidChangeConfiguration: handler => { state.configChanged = key => handler({ affectsConfiguration: id => id === key }); },
      openTextDocument: doc => doc,
    },
    window: {
      showInputBox: options => {
        if (!options.password) return 'Explain the counter';
        state.enteringKey?.();
        return state.key;
      },
      showErrorMessage: error => state.errors.push(error),
      showInformationMessage: message => state.notices.push(message),
      showWarningMessage: (message, options, ...choices) => {
        state.dialogs.push({ message, options, choices });
        return state.choice;
      },
      showTextDocument: doc => state.answers.push(doc),
      withProgress: (_, run) => run({}, {
        get isCancellationRequested() { return !!state.cancelled; },
        onCancellationRequested: cancel => {
          state.cancel = () => { state.cancelled = true; cancel(); };
          return { dispose() {} };
        },
      }),
    },
  };
  const secrets = {
    store: (id, key) => { credentials.set(id, key); state.secretChanged(id); state.afterStore?.(id, credentials); },
    get: id => credentials.get(id),
    delete: id => { credentials.delete(id); state.secretChanged(id); },
    onDidChange: handler => { state.secretChanged = key => handler({ key }); },
  };
  registerAssistant(vscode, { subscriptions: [], secrets }, () => ({ dialect: 'rc4', selection: state.selection }),
    (dialect, content) => state.answers.push({ dialect, content }));
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    state.requests.push({ url, ...options });
    return state.respond?.(options) ?? Response.json({ answer: 'A counter.' });
  });
  state.workspace = vscode.workspace;
  state.key = 'fixture';
  return state;
}

test('untrusted, unconfigured and declined requests send nothing', async t => {
  const app = editor(t);
  app.workspace.isTrusted = false;
  await app.run('ask');
  app.workspace.isTrusted = true;
  app.choice = undefined;
  await app.run('draft');
  app.url = '';
  await app.run('ask');
  assert.deepEqual(app.errors, []);
  assert.deepEqual(app.requests, []);
  assert.deepEqual(app.answers, []);
});

test('only explicit consent includes the selection and answers open as plain text', async t => {
  const app = editor(t);
  await app.run('ask');
  app.choice = 'Include Selection';
  await app.run('ask');
  assert.equal(app.dialogs[0].options.modal, true);
  assert.ok(app.dialogs[0].message.includes(app.url));
  assert.equal(JSON.parse(app.requests[0].body).question, 'Explain the counter');
  assert.ok(JSON.parse(app.requests[1].body).question.endsWith(app.selection));
  assert.deepEqual(app.answers[0], { language: 'plaintext', content: 'A counter.' });
  assert.deepEqual(app.errors, []);
});

test('the key is scoped to one endpoint and clearing it prevents reuse', async t => {
  const app = editor(t);
  const first = app.url;
  await app.run('setApiKey');
  app.key = undefined;
  app.url = 'https://example.invalid/another';
  await app.run('ask');
  app.url = first;
  await app.run('ask');
  await app.run('clearApiKey');
  await app.run('ask');
  assert.equal(app.requests.length, 1);
  assert.equal(app.requests[0].url, first + '/iqav1');
  assert.equal(app.requests[0].headers.Authorization, 'Bearer fixture');
  assert.deepEqual(app.errors, []);
});

test('account checks are explicit and only use the configured personal-token endpoint', async t => {
  const app = editor(t);
  await app.run('testConnection');
  assert.deepEqual(app.requests, []);
  app.url = 'https://example.invalid/vscode/v1/';
  await app.run('setApiKey');
  assert.deepEqual(app.requests, []);
  app.respond = () => Response.json({
    user_id: 'alice', expires_at: '2031-01-01T12:00:00Z',
    capabilities: ['knowledge_base'], limits: { per_minute: 10, per_day: 100, concurrent: 2 },
  });
  await app.run('testConnection');
  assert.deepEqual(app.errors, []);
  assert.match(app.notices.at(-1), /alice/);
  assert.equal(app.requests[0].url, app.url + 'me');
  assert.equal(app.requests[0].headers.Authorization, 'Bearer fixture');
  app.respond = () => new Response('', { status: 401 });
  await app.run('testConnection');
  assert.equal(app.errors.length, 1);
  assert.equal(app.requests.length, 2);
  assert.ok(app.requests.every(r => r.url === app.url + 'me'));
  app.workspace.isTrusted = false;
  await app.run('testConnection');
  assert.equal(app.requests.length, 2);
});

test('cancelling a pending request aborts delivery even if the transport returns a late answer', async t => {
  const app = editor(t);
  app.respond = () => { app.cancel(); return Response.json({ answer: 'Late answer' }); };
  await app.run('ask');
  assert.ok(app.requests[0].signal.aborted);
  assert.deepEqual(app.answers, []);
  assert.deepEqual(app.errors, []);
});

test('a draft opens under the requested dialect and final advisories can be reviewed separately', async t => {
  const app = editor(t);
  const events = [
    ['turn', { session_id: 'one', dialect: 'rc4' }],
    ['code', { code: 'NOP\nSET I1 0\nEND' }],
    ['validation', { dialect: 'rc4', valid: true, diagnostics: [{ severity: 'warning', message: 'Verify the profile.' }] }],
  ];
  const stream = events.map(([name, data]) => 'event: ' + name + '\ndata: ' + JSON.stringify(data) + '\n\n').join('');
  const responses = [Response.json({ session_id: 'one' }),
    new Response(stream + 'event: done\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } })];
  app.respond = () => { app.choice = 'Show Warnings'; return responses.shift(); };
  await app.run('draft');
  assert.deepEqual(app.errors, []);
  assert.deepEqual(app.answers, [
    { dialect: 'rc4', content: 'NOP\nSET I1 0\nEND' },
    { language: 'plaintext', content: 'Verify the profile.' },
  ]);
});

test('connection and generation recheck trust, URL and saved secret after token entry', async t => {
  const app = editor(t);
  const url = 'https://example.invalid/vscode/v1';
  app.url = url;
  app.enteringKey = () => { app.url = 'https://example.invalid/other'; };
  await app.run('testConnection');
  app.url = url;
  app.enteringKey = () => { app.workspace.isTrusted = false; };
  await app.run('draft');
  app.workspace.isTrusted = true;
  app.enteringKey = undefined;
  app.afterStore = (id, credentials) => credentials.set(id, 'different');
  await app.run('testConnection');
  await app.run('clearApiKey');
  await app.run('ask');
  assert.deepEqual(app.requests, []);
  assert.deepEqual(app.errors, []);
});

test('switching endpoint or changing credentials during session creation prevents sending a draft prompt', async t => {
  const app = editor(t);
  const base = 'https://example.invalid/vscode/v1';
  for (const change of ['switch', 'rotate', 'clear']) {
    app.url = base;
    app.respond = async () => {
      if (change === 'switch') {
        app.url = '';
        app.configChanged('siasunSpf.backendUrl');
      } else if (change === 'rotate') {
        app.secretChanged('siasunSpf.apiKey:' + base);
      } else {
        await app.run('clearApiKey');
      }
      return Response.json({ session_id: 'created' });
    };
    await app.run('draft');
  }
  assert.equal(app.requests.length, 3);
  assert.ok(app.requests.every(req => req.url === base + '/coding/sessions' && req.signal.aborted && req.body === '{}'));
  assert.deepEqual(app.answers, []);
  assert.deepEqual(app.errors, []);
});

test('unrelated settings and credentials leave pending commands active', async t => {
  const app = editor(t);
  app.respond = () => {
    app.configChanged('siasunSpf.dialect');
    app.secretChanged('siasunSpf.apiKey:https://example.invalid/another');
    return Response.json({ answer: 'Still active' });
  };
  await app.run('ask');
  assert.equal(app.answers[0].content, 'Still active');
  assert.equal(app.requests[0].signal.aborted, false);
});
