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

test('RC4 requests retain the selected dialect through normalized code and validation', async t => {
  const wire = turn.replace('rc5', 'rc4') + text +
    'event: code\ndata: {"code":"NOP\\nSET I1 1\\nEND"}\n\n' + valid.replace('rc5', 'rc4') + done;
  const responses = [session(), stream(wire)];
  const mock = t.mock.method(globalThis, 'fetch', async () => responses.shift());
  assert.deepEqual(await draft(base, 'fixture', 'rc4', 'Initialize a counter', signal), {
    code: 'NOP\nSET I1 1\nEND', warnings: [],
  });
  for (const { arguments: [, options] } of mock.mock.calls) {
    assert.equal(options.headers.Authorization, 'Bearer fixture');
    assert.equal(options.signal, signal);
  }
  assert.equal(JSON.parse(mock.mock.calls[1].arguments[1].body).dialect, 'rc4');
});

test('cancellation during a draft rejects any partially received program', async t => {
  const controller = new AbortController();
  const mock = t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/sessions')) return session();
    const streamBody = new ReadableStream({
      start(reader) {
        reader.enqueue(Buffer.from(turn + text));
        options.signal.addEventListener('abort', () => reader.error(new Error('sensitive upstream detail')));
        queueMicrotask(() => controller.abort());
      },
    });
    return stream(streamBody);
  });
  await assert.rejects(draft(base, 'fixture', 'rc5', 'Count', controller.signal), error => {
    assert.doesNotMatch(error.message, /sensitive|fixture|NOP/);
    return true;
  });
  assert.equal(mock.mock.calls[1].arguments[1].signal.aborted, true);
});

test('public accounts use only /me and public draft ownership comes from the token', async t => {
  const { getAccount, isPublic } = require('../out/backend');
  const api = base + '/vscode/v1';
  const limits = { per_minute: 10, per_day: 100, concurrent: 2 };
  const expires = '2030-01-01T00:00:00Z';
  const replies = [
    Response.json({ user_id: 'u', capabilities: ['ask'], expires_at: expires, limits, secret: 'hidden' }),
    session(), stream(turn + text + valid + done), new Response('hidden', { status: 401 }),
  ];
  const mock = t.mock.method(globalThis, 'fetch', async () => replies.shift());
  assert.equal(isPublic(base), false);
  assert.equal(isPublic(api + '/'), true);
  await assert.rejects(getAccount(base, 'test-token', signal), /vscode/);
  assert.deepEqual(await getAccount(api, 'test-token', signal), {
    userId: 'u', expiresAt: expires, capabilities: ['ask'], limits,
  });
  await draft(api, 'test-token', 'rc5', 'Count', signal);
  await assert.rejects(getAccount(api, 'test-token', signal), /rejected/);
  const calls = mock.mock.calls.map(call => call.arguments);
  assert.deepEqual(calls.map(([url]) => url), ['/me', '/coding/sessions', '/coding_generic/sessions/job-1/stream', '/me'].map(path => api + path));
  assert.equal(calls[0][1].method, 'GET');
  assert.equal(calls[0][1].body, undefined);
  assert.deepEqual(JSON.parse(calls[1][1].body), {});
});

test('public HTTP failures show only bounded numeric retry advice', async t => {
  const responses = ['12', 'sensitive detail'].map(retry =>
    new Response('server detail', { status: 429, headers: { 'Retry-After': retry } }));
  t.mock.method(globalThis, 'fetch', async () => responses.shift());
  for (const pattern of [/429.*12 seconds/, /429.*later/]) {
    await assert.rejects(ask(base + '/vscode/v1', 'key', 'rc5', 'Question', signal), error => {
      assert.match(error.message, pattern);
      assert.doesNotMatch(error.message, /detail/);
      return true;
    });
  }
});

test('public cancellation interrupts a pending read and separately cancels the server session', async t => {
  const controller = new AbortController();
  let interrupted = false;
  const api = base + '/vscode/v1';
  const mock = t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('/sessions')) return session();
    if (url.endsWith('/cancel')) return new Response('server detail', { status: 503 });
    return stream(new ReadableStream({
      start(reader) {
        reader.enqueue(Buffer.from(turn + text + valid));
        setImmediate(() => controller.abort());
      },
      cancel() { interrupted = true; },
    }));
  });
  await assert.rejects(draft(api, 'key', 'rc5', 'Count', controller.signal), /cancelled/);
  assert.equal(interrupted, true);
  const [url, cancel] = mock.mock.calls.at(-1).arguments;
  assert.equal(url, api + '/coding/sessions/job-1/cancel');
  assert.equal(cancel.method, 'POST');
  assert.equal(cancel.headers.Authorization, 'Bearer key');
  assert.equal(cancel.signal.aborted, false);
});

test('a stale correction, malformed UTF-8 or post-completion event cannot open a program', async t => {
  const wire = turn + text + valid;
  const streams = [
    wire + 'event: correcting\ndata: {}\n\n' + valid + done,
    Buffer.concat([Buffer.from(wire + done), Buffer.of(0xff)]),
    wire + done + replacement,
  ];
  const queue = streams.flatMap(data => [session(), stream(data)]);
  t.mock.method(globalThis, 'fetch', async () => queue.shift());
  for (const _ of streams) await assert.rejects(draft(base, 'key', 'rc5', 'Count', signal), /invalid|malformed/);
});
