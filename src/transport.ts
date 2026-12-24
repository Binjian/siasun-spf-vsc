const maxBytes = 4 * 1024 * 1024;

export function endpoint(input: string): string {
  const raw = input.trim();
  const invalid = new Error('Use an HTTPS backend URL or loopback HTTP, without credentials, query or fragment.');
  if (!/^https?:\/\/[^/]/i.test(raw) || /[?#\\\s]/.test(raw)) throw invalid;
  let url: URL;
  try { url = new URL(raw); } catch { throw invalid; }
  const local = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(url.hostname);
  if (url.username || url.password || (url.protocol === 'http:' && !local)) throw invalid;
  return url.href.replace(/\/+$/, '');
}

export function isPublic(baseUrl: string) {
  return endpoint(baseUrl).endsWith('/vscode/v1');
}

export function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('The backend returned an incomplete or invalid response.');
}

export function record(value: unknown): Record<string, unknown> {
  check(value && typeof value === 'object' && !Array.isArray(value));
  return value as Record<string, unknown>;
}

export function identifier(value: unknown): string {
  check(typeof value === 'string' && /^[\w-]+$/.test(value));
  return value;
}

export function parse(text: string): unknown {
  try { return JSON.parse(text); } catch { throw new Error('The backend returned invalid JSON.'); }
}

function ensureActive(signal: AbortSignal) {
  if (signal.aborted) throw new Error('The backend request was cancelled.');
}

async function request(url: string, key: string, signal: AbortSignal, method: string, body?: object, accept = 'application/json') {
  ensureActive(signal);
  let response: Response;
  try {
    response = await fetch(url, {
      method, signal, redirect: 'error', body: JSON.stringify(body),
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', Accept: accept },
    });
  } catch {
    ensureActive(signal);
    throw new Error('Could not reach the backend. Check the URL and connection.');
  }
  const contentType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  if (!response.ok || (response.status !== 204 && contentType !== accept) || signal.aborted) {
    await response.body?.cancel().catch(() => {});
    ensureActive(signal);
    if ([401, 403].includes(response.status)) throw new Error('The backend rejected the API key or personal token.');
    if (response.status === 429) {
      const retry = response.headers.get('retry-after') ?? '';
      const delay = /^\d{1,6}$/.test(retry) ? ' Retry in ' + retry + ' seconds.' : ' Try again later.';
      throw new Error('Backend request limit reached (HTTP 429).' + delay);
    }
    if (!response.ok) throw new Error('Backend request failed (HTTP ' + response.status + ').');
    throw new Error('Unexpected backend response type. Check the backend URL.');
  }
  return response;
}

async function* chunks(response: Response, signal: AbortSignal) {
  check(response.body);
  const reader = response.body.getReader();
  const cancel = () => reader.cancel().catch(() => {});
  signal.addEventListener('abort', cancel, { once: true });
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  try {
    ensureActive(signal);
    for (;;) {
      const { value, done } = await reader.read();
      ensureActive(signal);
      if (done) {
        yield decoder.decode();
        return;
      }
      bytes += value.byteLength;
      if (bytes > maxBytes) break;
      yield decoder.decode(value, { stream: true });
    }
  } catch {
    ensureActive(signal);
    throw new Error('The backend response was interrupted or malformed.');
  } finally {
    signal.removeEventListener('abort', cancel);
    await cancel();
  }
  throw new Error('The backend response exceeded 4 MiB.');
}

export async function json(url: string, key: string, signal: AbortSignal, method = 'GET', body?: object) {
  const response = await request(url, key, signal, method, body);
  if (response.status === 204) return undefined;
  let text = '';
  for await (const chunk of chunks(response, signal)) text += chunk;
  return parse(text);
}

// Keep partial lines across chunks. A CR followed by LF is one terminator
// even when split across two reads. Preserve indentation and blank data lines.
async function* frames(response: Response, signal: AbortSignal) {
  let line = '';
  let cr = false;
  let name = 'message';
  const data: string[] = [];
  for await (const chunk of chunks(response, signal)) {
    for (const char of chunk) {
      if (cr && char === '\n') { cr = false; continue; }
      cr = char === '\r';
      if (!cr && char !== '\n') {
        line += char;
        continue;
      }
      if (!line) {
        check(data.length || name === 'message');
        if (data.length) yield { name, value: data.join('\n') };
        name = 'message';
        data.length = 0;
      } else if (line.startsWith('event:')) {
        name = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        data.push(line.slice(line.startsWith('data: ') ? 6 : 5));
      }
      line = '';
    }
  }
  check(!line && !data.length && name === 'message');
}

// EOF and [DONE] must agree. An error or correction can follow a valid
// candidate, so callers may show progress but only return programs at EOF.
export async function* events(base: string, key: string, signal: AbortSignal, resource: string,
  streamResource: string, session: string, body: object) {
  ensureActive(signal);
  const path = '/sessions/' + identifier(session);
  let done = false;
  try {
    const response = await request(base + streamResource + path + '/stream', key, signal, 'POST', body, 'text/event-stream');
    for await (const frame of frames(response, signal)) {
      ensureActive(signal);
      check(!done);
      if (frame.name === 'error') throw new Error('The backend could not return a complete, validated response.');
      if (frame.name === 'done') {
        check(frame.value === '[DONE]');
        done = true;
      } else if (frame.name !== 'thinking') {
        yield frame;
      }
    }
    ensureActive(signal);
    check(done);
  } finally {
    if (signal.aborted && isPublic(base)) {
      // Use an independent deadline. The original signal is already aborted.
      await json(base + resource + path + '/cancel', key, AbortSignal.timeout(5000), 'POST').catch(() => {});
    }
  }
}
