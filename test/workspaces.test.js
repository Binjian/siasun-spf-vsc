const test = require('node:test');
const assert = require('node:assert/strict');
const { WorkspaceClient } = require('../out/workspaces');

const base = 'https://example.invalid/api/vscode/v1';
const key = 'personal-token';
const client = new WorkspaceClient(base + '/', key, new AbortController().signal);
const input = { prompt: 'Count', dialect: 'rc4' };
const identity = { session_id: 'chat', turn_id: 'first' };
const metadata = { ...identity, dialect: 'rc4' };
const validation = { valid: true, syntax_valid: true, dialect: 'rc4' };
const saved = { ...input, id: 'first', session_id: 'chat', status: 'Complete', code: 'NOP\nEND', validation };
const source = { number: 3, title: 'Manual', page: 12, excerpt: '说明', path: 'hidden' };
const event = (name, data) => 'event: ' + name + '\ndata: ' + JSON.stringify(data) + '\n\n';
const turn = event('turn', metadata);
const done = 'event: done\ndata: [DONE]\n\n';
const stream = body => new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });

function replies(t, ...queue) {
  const mock = t.mock.method(globalThis, 'fetch', async () => queue.shift());
  return () => mock.mock.calls.map(call => {
    const [url, options] = call.arguments;
    assert.equal(options.headers.Authorization, 'Bearer ' + key);
    assert.equal(options.redirect, 'error');
    assert.ok(url.startsWith(base + '/'));
    return [options.method, url.slice(base.length), options.body && JSON.parse(options.body)];
  });
}

test('conversation routes require a personal endpoint, omit identity and encode opaque cursors', async t => {
  const chat = { session_id: 'chat', title: 'Test', user_id: 'hidden' };
  const requests = replies(t,
    Response.json(chat), Response.json({ sessions: [chat], next_cursor: 'next' }),
    Response.json([{ ...saved, sources: [source], thinking: 'hidden' }]), new Response(null, { status: 204 }),
  );
  assert.throws(() => new WorkspaceClient('https://example.invalid', key, new AbortController().signal), /vscode/);
  await assert.rejects(client.read('general', '../other'), /invalid/);
  const session = await client.create('general', 'Test');
  assert.deepEqual(session, { id: 'chat', title: 'Test' });
  assert.deepEqual(await client.history('general', '1&limit=99'), { sessions: [session], nextCursor: 'next' });
  const [answer] = await client.read('general', 'chat');
  assert.deepEqual(answer.sources, ['[E3] Manual p. 12 说明']);
  assert.doesNotMatch(JSON.stringify(answer), /hidden/);
  await client.remove('general', 'chat');
  assert.deepEqual(requests(), [
    ['POST', '/knowledge_base/sessions', { title: 'Test' }],
    ['GET', '/knowledge_base/session-history?limit=8&cursor=1%26limit%3D99', undefined],
    ['GET', '/knowledge_base/sessions/chat/turns', undefined],
    ['DELETE', '/knowledge_base/sessions/chat', undefined],
  ]);
});

test('knowledge progress arrives before completion, without thinking or internal reference fields', async t => {
  let writer;
  const body = new ReadableStream({ start(controller) { writer = controller; } });
  const requests = replies(t, stream(body));
  const updates = [];
  const pending = client.stream('general', 'chat', input, text => updates.push(text));
  const start = turn + ': heartbeat\n\nevent: thinking\ndata: hidden\n\ndata: 说明\n\n';
  for (const byte of Buffer.from(start.replaceAll('\n', '\r\n'))) writer.enqueue(Uint8Array.of(byte));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(updates, ['说明']);
  writer.enqueue(Buffer.from('data: .\n\n' + event('sources', { ...identity, sources: [source] }) + event('snippets', []) + done));
  writer.close();
  const answer = await pending;
  assert.deepEqual(updates, ['说明', '说明.']);
  assert.deepEqual(answer.sources, ['[E3] Manual p. 12 说明']);
  assert.doesNotMatch(JSON.stringify(answer), /hidden/);
  assert.deepEqual(requests(), [['POST', '/knowledge_base/sessions/chat/stream',
    { ...input, category: 'NA', resolve_selectors: 'na', think: false }]]);
});

test('generic stream exposes only corrected code validated for the selected controller', async t => {
  const wire = turn + event('code', { code: 'stale' }) + event('validation', { ...validation, valid: false })
    + event('correcting', { attempt: 1 }) + event('code', { code: saved.code }) + event('validation', validation);
  const requests = replies(t, stream(wire + done), stream(wire + event('error', { error: 'hidden' }) + done));
  const progress = [];
  const result = await client.stream('generic', 'chat', input, text => progress.push(text));
  assert.deepEqual(result.programs, [{ code: saved.code, warnings: [] }]);
  assert.doesNotMatch(JSON.stringify(progress), /stale|NOP/);
  await assert.rejects(client.stream('generic', 'chat', input, () => {}), /validated/);
  assert.equal(requests()[0][1], '/coding_generic/sessions/chat/stream');
});

test('partial, mismatched and invalid historical programs stay read-only', async t => {
  replies(t, Response.json([
    saved, { ...saved, status: 'Partial' }, { ...saved, validation: null },
    { ...saved, validation: { ...validation, dialect: 'rc5' } }, { ...saved, host_language: 'cpp' },
    { ...saved, validation: { ...validation, diagnostics: [{ severity: 'error' }] } },
  ]));
  const history = await client.read('generic', 'chat');
  assert.deepEqual(history.map(turn => turn.programs.length), [1, 0, 0, 0, 0, 0]);
});

test('templates resume a waiting turn, keep macro text and offer only validated expansions', async t => {
  const snippet = { dialect: 'rc4', template_code: 'MACRO', code: saved.code, validation };
  const waiting = { ...saved, category: 'NA', status: 'AwaitingSelection', code: 'Select category' };
  const body = event('turn', { ...metadata, category: 'welding' }) + 'data: Explanation\n\n'
    + event('snippets', [snippet, { ...snippet, validation: { ...validation, syntax_valid: false } }]) + done;
  const requests = replies(t,
    Response.json({ welding: '焊接' }), Response.json([{ id: 'first' }]), Response.json(waiting), stream(body),
  );
  assert.deepEqual(await client.categories('rc4'), { welding: '焊接' });
  const [pending] = await client.read('template', 'chat');
  assert.equal(pending.status, 'AwaitingSelection');
  assert.deepEqual(pending.programs, []);
  const resume = { ...input, category: 'welding', turnId: pending.id };
  const result = await client.stream('template', 'chat', resume, () => {});
  assert.equal(result.text, 'Explanation\n\nMACRO');
  assert.deepEqual(result.programs, [{ code: saved.code, warnings: [] }]);
  assert.deepEqual(requests(), [
    ['GET', '/program_rag/categories?dialect=rc4', undefined],
    ['GET', '/program_rag/sessions/chat/turn-summaries', undefined],
    ['GET', '/program_rag/sessions/chat/turns/first', undefined],
    ['POST', '/coding_template/sessions/chat/stream',
      { ...input, category: 'welding', think: false, selection_action: { turn_id: 'first' } }],
  ]);
});

test('rejects misdirected sources, history and selection continuations', async t => {
  const body = turn + event('sources', { ...identity, turn_id: 'other', sources: [source] }) + 'data: message\n\n' + done;
  const responses = replies(t,
    stream(body), Response.json([{ ...saved, session_id: 'other' }]), Response.json([{ id: '../other' }]),
    stream(event('turn', { ...metadata, category: 'welding' }) + 'data: message\n\n' + event('snippets', []) + done),
  );
  await assert.rejects(client.stream('general', 'chat', input, () => {}), /invalid/);
  await assert.rejects(client.read('generic', 'chat'), /invalid/);
  await assert.rejects(client.read('template', 'chat'), /invalid/);
  await assert.rejects(client.stream('template', 'chat', { ...input, category: 'NA' }, () => {}), /invalid/);
  const resume = { ...input, category: 'welding', turnId: 'other' };
  await assert.rejects(client.stream('template', 'chat', resume, () => {}), /invalid/);
  assert.equal(responses().length, 4);
});

const sourceInput = { prompt: 'NOP\r\n// 🙃 测试\r\nEND', dialect: 'rc5', language: 'zh', filename: 'demo.spf' };
const analysis = {
  ...identity, id: 'first', dialect: 'rc5', status: 'Complete', analysis: 'Explanation',
  original_code: sourceInput.prompt, annotated_code: '// First\r\n' + sourceInput.prompt,
  validation: { dialect: 'rc5', diagnostics: [{ start: [1, 2], message: 'Check bounds' }] },
  sources: [source],
};
const analysisFrame = result => event('turn', identity) + event('progress', { phase: 'comments', completed: 2, total: 3 })
  + event('result', result) + done;

test('source analysis binds the result to the submitted text and supports a read-only comparison', async t => {
  const requests = replies(t, stream(analysisFrame(analysis)), Response.json([analysis]));
  const progress = [];
  const result = await client.stream('analysis', 'chat', sourceInput, message => progress.push(message));
  assert.deepEqual(progress, ['comments 2/3…']);
  assert.equal(result.original, sourceInput.prompt);
  assert.equal(result.annotated, analysis.annotated_code);
  assert.equal(result.text, 'Explanation\nLine 1 — Check bounds');
  assert.deepEqual(result.sources, ['[E3] Manual p. 12 说明']);
  assert.deepEqual(result.programs, []);
  assert.deepEqual(await client.read('analysis', 'chat'), [result]);
  assert.deepEqual(requests(), [
    ['POST', '/coding_analysis/sessions/chat/stream', {
      code: sourceInput.prompt, dialect: 'rc5', language: 'zh', filename: 'demo.spf', category: 'NA', resolve_selectors: 'na',
    }],
    ['GET', '/coding_analysis/sessions/chat/turns', undefined],
  ]);
});

test('partial analysis shows diagnostics without comparison or editor actions', async t => {
  const partial = { ...analysis, status: 'Partial', error: 'hidden', annotated_code: 'changed' };
  replies(t, stream(analysisFrame(partial)));
  const result = await client.stream('analysis', 'chat', sourceInput, () => {});
  assert.equal(result.status, 'Partial');
  assert.match(result.text, /Check bounds/);
  assert.doesNotMatch(JSON.stringify(result), /hidden|changed/);
  assert.equal(result.original, undefined);
  assert.equal(result.annotated, undefined);
  assert.deepEqual(result.programs, []);
});

test('analysis rejects path disclosure, mismatched originals, instruction edits and interrupted results', async t => {
  const cases = [
    { id: 'other' }, { session_id: 'other' }, { dialect: 'rc4' },
    { original_code: 'END', annotated_code: 'END' }, { annotated_code: 'NOP\nEND' },
    { annotated_code: 'SET I1 1\r\n' + sourceInput.prompt },
    { annotated_code: sourceInput.prompt.replaceAll('\r\n', '\n') },
    { annotated_code: '// injected\rSET I1 1\r\n' + sourceInput.prompt },
    { status: 'Complete', error: 'hidden' },
  ];
  const requests = replies(t, ...cases.map(change => stream(analysisFrame({ ...analysis, ...change }))),
    stream(event('turn', identity) + done), stream(analysisFrame(analysis).replace(done, '')));
  await assert.rejects(client.stream('analysis', 'chat', { ...sourceInput, filename: '/secret/file' }, () => {}), /invalid/);
  assert.deepEqual(requests(), []);
  for (let index = 0; index < cases.length + 2; index++) {
    await assert.rejects(client.stream('analysis', 'chat', sourceInput, () => {}), /invalid/);
  }
});

async function checkSmoke(t, withAsk) {
  const { smoke } = require('../scripts/test-ai');
  const capabilities = ['knowledge_base', 'coding', 'program_rag', 'coding_analysis'];
  if (withAsk) capabilities.push('ask');
  const queue = [Response.json({
    user_id: 'private', expires_at: '2030-01-01T00:00:00Z', capabilities,
    limits: { per_minute: 10, per_day: 100, concurrent: 2 },
  })];
  const chat = () => Response.json({ session_id: 'chat', title: 'private' });
  const removed = () => new Response(null, { status: 204 });
  for (const dialect of ['rc4', 'rc5']) {
    const meta = event('turn', { ...identity, dialect });
    const report = { ...validation, dialect };
    const code = { ...saved, dialect, validation: report };
    const template = { ...code, category: 'palletizing', snippets: [code] };
    const result = { ...analysis, dialect, original_code: saved.code, annotated_code: saved.code, validation: report };
    if (withAsk) queue.push(Response.json({ answer: 'private', status: 'Complete' }));
    queue.push(
      chat(), stream(meta + 'data: private\n\n' + done), Response.json([code]), removed(),
      chat(), stream(meta + event('code', code) + event('validation', report) + done), Response.json([code]), removed(),
      Response.json({ NA: 'unspecified', palletizing: '码垛' }),
      chat(), stream(event('turn', { ...identity, dialect, category: 'palletizing' }) + 'data: private\n\n'
        + event('snippets', [code]) + done), Response.json([{ id: 'first' }]), Response.json(template), removed(),
      chat(), stream(analysisFrame(result)), Response.json([result]), removed(),
    );
  }
  const requests = replies(t, ...queue);
  const logs = [];
  await smoke(base, key, (...args) => logs.push(args));
  assert.equal(logs.length, withAsk ? 10 : 8);
  assert.doesNotMatch(JSON.stringify(logs), /private|personal-token|NOP|END/);
  const calls = requests();
  assert.equal(calls.filter(([method]) => method === 'DELETE').length, 8);
  assert.equal(calls.filter(([, path]) => path === '/iqav1').length, withAsk ? 2 : 0);
  assert.deepEqual(calls.filter(([, path]) => path.endsWith('/stream')).map(([, path, body]) => [path, body.dialect]),
    ['rc4', 'rc5'].flatMap(dialect => ['knowledge_base', 'coding_generic', 'coding_template', 'coding_analysis']
      .map(route => ['/' + route + '/sessions/chat/stream', dialect])));
}

test('the opt-in smoke test covers both controllers, deletes test sessions and logs only outcomes',
  t => checkSmoke(t, true));
test('without one-shot Ask the smoke test still checks all four tabs on both controllers',
  t => checkSmoke(t, false));

test('smoke failures still remove the synthetic legacy session without logging model output', async t => {
  const { smoke } = require('../scripts/test-ai');
  const legacy = 'https://example.invalid';
  const queue = [
    Response.json({ answer: 'private' }), Response.json({ session_id: 'chat' }),
    stream(turn + event('error', { detail: 'private' }) + done), new Response(null, { status: 204 }),
  ];
  const mock = t.mock.method(globalThis, 'fetch', async () => queue.shift());
  await assert.rejects(smoke(undefined, undefined), /SPF_AI_TEST_URL/);
  assert.equal(mock.mock.callCount(), 0);
  await assert.rejects(smoke(legacy, key, () => {}), /validated/);
  const [url, options] = mock.mock.calls.at(-1).arguments;
  assert.equal(url, legacy + '/coding/sessions/chat');
  assert.equal(options.method, 'DELETE');
});
