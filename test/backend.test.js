const test = require('node:test');
const assert = require('node:assert/strict');
const { ask, draft, endpoint } = require('../out/backend');

const base = 'https://example.invalid/api';
const signal = new AbortController().signal;
const session = () => Response.json({ session_id: 'job-1' }, { status: 201 });
const turn = 'event: turn\ndata: {"session_id":"job-1","dialect":"rc5"}\n\n';
const text = 'data: ```\ndata: \n\ndata: NOP\ndata:   // 测试\ndata: END\n\ndata: \ndata: ```\n\n';
const valid = 'event: validation\ndata: {"valid":true,"dialect":"rc5"}\n\n';
const replacement = 'event: code\ndata: {"code":"NOP\\r\\nEND"}\n\n';
const done = 'event: done\ndata: [DONE]\n\n';
const stream = body => new Response(body, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });

test('endpoint normalizes reverse proxies and permits plain HTTP only on loopback', () => {
  assert.equal(endpoint(' HTTPS://EXAMPLE.INVALID:443/api/// '), base);
  for (const host of ['localhost', '127.0.0.1', '[::1]']) {
    assert.equal(endpoint('http://' + host + ':40000/'), 'http://' + host + ':40000');
  }
  for (const url of ['', 'http://localhost.example', 'http://example.com', 'file:///etc', 'https://user:pass@host',
    'https://host?q=1', 'https://host#x', 'https://bad host', 'https://example:99999']) {
    assert.throws(() => endpoint(url), /HTTPS/);
  }
});

test('ask posts only a one-shot question and the chosen dialect', async t => {
  const mock = t.mock.method(globalThis, 'fetch', async () => Response.json({ answer: 'Result', status: 'Complete' }));
  assert.equal(await ask(base, 'key', 'rc4', 'Explain SET', signal), 'Result');
  const [url, options] = mock.mock.calls[0].arguments;
  assert.equal(url, base + '/iqav1');
  assert.equal(options.method, 'POST');
  assert.equal(options.headers.Authorization, 'Bearer key');
  assert.equal(options.redirect, 'error');
  assert.equal(options.signal, signal);
  assert.deepEqual(JSON.parse(options.body), { question: 'Explain SET', dialect: 'rc4', think: false });
});

test('response errors do not disclose server text, transport errors or secrets', async t => {
  const queue = [
    new Response('secret', { status: 403 }),
    new Response('secret', { status: 502 }),
    new Response('secret', { headers: { 'Content-Type': 'application/json' } }),
    Response.json({ answer: 'secret', status: 'Partial' }),
    Response.json({ answer: '  ' }),
    Response.json({ answer: 'a'.repeat(4 * 1024 * 1024) }),
  ];
  t.mock.method(globalThis, 'fetch', async () => {
    if (!queue.length) throw new Error('secret');
    return queue.shift();
  });
  for (const pattern of [/API key/, /502/, /invalid/, /invalid/, /invalid/, /4 MiB/, /reach/]) {
    await assert.rejects(ask(base, 'secret', 'rc5', 'test', signal), error => {
      assert.match(error.message, pattern);
      assert.doesNotMatch(error.message, /secret/);
      return true;
    });
  }
});

test('draft preserves indentation and split UTF-8 characters across SSE frames', async t => {
  const metadata = ': keep-alive\n\nevent: sources\ndata: []\n\nevent: thinking\ndata: "ignored"\n\n';
  const bytes = Buffer.from((turn + metadata + text + valid + done).replaceAll('\n', '\r\n'));
  const chunks = new ReadableStream({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  });
  const replies = [session(), stream(chunks)];
  const mock = t.mock.method(globalThis, 'fetch', async () => replies.shift());
  assert.deepEqual(await draft(base, 'key', 'rc5', 'Generate', signal), { code: 'NOP\n  // 测试\nEND', warnings: [] });
  const [[createUrl, create], [streamUrl, request]] = mock.mock.calls.map(call => call.arguments);
  assert.equal(createUrl, base + '/coding/sessions');
  assert.match(JSON.parse(create.body).user_id, /^[a-f0-9-]{36}$/);
  assert.equal(streamUrl, base + '/coding_generic/sessions/job-1/stream');
  assert.deepEqual(JSON.parse(request.body), { prompt: 'Generate', dialect: 'rc5', think: false });
  assert.equal(request.headers.Accept, 'text/event-stream');
  assert.equal(request.redirect, 'error');
});

test('draft accepts the exact corrected code only after validation', async t => {
  const report = valid.replace('true', 'true,"diagnostics":[{"severity":"warning","start":[3,2],"message":"Unknown bounds."}]');
  const wire = turn + text + valid.replace('true', 'false') + 'event: correcting\ndata: {}\n\n' + replacement + report + done;
  const replies = [session(), stream(wire)];
  t.mock.method(globalThis, 'fetch', async () => replies.shift());
  assert.deepEqual(await draft(base, 'key', 'rc5', 'Generate', signal), { code: 'NOP\r\nEND', warnings: ['Line 3 — Unknown bounds.'] });
});

test('draft rejects failed, incomplete, unvalidated, or mismatched streams', async t => {
  const cases = [
    turn + text + valid,
    turn + text + done,
    turn + text + valid.replace('true', 'false') + done,
    turn + text + valid + replacement + done,
    turn + text + valid.replace('true', 'true,"diagnostics":[{"severity":"error"}]') + done,
    turn + text + valid + 'event: error\ndata: internal error\n\n' + done,
    turn + text + valid + 'event: error\n\n' + done,
    turn + text + valid + 'event: interrupted\ndata: {}\n\n' + done,
    turn.replace('rc5', 'rc4') + text + valid + done,
    turn.replace('job-1', 'job-2') + text + valid + done,
    turn.replace('{', '{"host_language":"cpp",') + text + valid + done,
    turn + text + valid.replace('rc5', 'rc4') + done,
    turn + text + valid + done.slice(0, -1),
  ];
  const replies = cases.flatMap(wire => [session(), stream(wire)]);
  t.mock.method(globalThis, 'fetch', async () => replies.shift());
  for (const wire of cases) {
    await assert.rejects(draft(base, 'key', 'rc5', 'Generate', signal), /invalid|validated/, wire);
  }
});

test('draft never follows a path supplied in a malformed session ID', async t => {
  const mock = t.mock.method(globalThis, 'fetch', async () => Response.json({ session_id: '../../other' }));
  await assert.rejects(draft(base, 'key', 'rc5', 'Generate', signal), /invalid/);
  assert.equal(mock.mock.callCount(), 1);
});
