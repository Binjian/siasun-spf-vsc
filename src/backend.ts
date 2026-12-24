import { randomUUID } from 'node:crypto';
import type { Dialect } from './catalog';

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

export interface Account {
  userId: string;
  expiresAt: string;
  capabilities: string[];
  limits: { per_minute: number; per_day: number; concurrent: number };
}

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('The backend returned an incomplete or invalid response.');
}

function parseObject(text: string): Record<string, unknown> {
  let parsed;
  try { parsed = JSON.parse(text); } catch { throw new Error('The backend returned invalid JSON.'); }
  check(parsed && typeof parsed === 'object' && !Array.isArray(parsed));
  return parsed;
}

// Read to EOF before displaying anything. A stream can replace or invalidate an
// earlier draft, and the final error event can still be followed by [DONE].
async function request(url: string, key: string, body: object | undefined, signal: AbortSignal, accept = 'application/json') {
  let response: Response;
  try {
    response = await fetch(url, {
      method: body === undefined ? 'GET' : 'POST', signal, redirect: 'error', body: JSON.stringify(body),
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: accept },
    });
  } catch {
    throw new Error('Could not reach the backend. Check the URL and connection.');
  }
  if (!response.ok || response.headers.get('content-type')?.split(';')[0]?.trim() !== accept) {
    await response.body?.cancel().catch(() => {});
    if ([401, 403].includes(response.status)) throw new Error('The backend rejected the API key.');
    if (!response.ok) throw new Error(`Backend request failed (HTTP ${response.status}).`);
    throw new Error('Unexpected backend response type. Check the backend URL.');
  }
  check(response.body);
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let result = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return result + decoder.decode();
      bytes += value.byteLength;
      if (bytes > maxBytes) break;
      result += decoder.decode(value, { stream: true });
    }
  } catch {
    throw new Error('The backend response was interrupted or malformed.');
  } finally {
    await reader.cancel().catch(() => {});
  }
  throw new Error('The backend response exceeded 4 MiB.');
}

export async function getAccount(baseUrl: string, key: string, signal: AbortSignal): Promise<Account> {
  const base = endpoint(baseUrl);
  if (!isPublic(base)) throw new Error('Account access requires a backend URL ending in /vscode/v1.');
  const account = parseObject(await request(base + '/me', key, undefined, signal));
  const { user_id, expires_at, capabilities, limits } = account;
  check(typeof user_id === 'string' && user_id.trim() && typeof expires_at === 'string' && Number.isFinite(Date.parse(expires_at)));
  check(Array.isArray(capabilities) && capabilities.every(name => typeof name === 'string'));
  check(limits && typeof limits === 'object' && 'per_minute' in limits && 'per_day' in limits && 'concurrent' in limits);
  const { per_minute, per_day, concurrent } = limits;
  check(typeof per_minute === 'number' && typeof per_day === 'number' && typeof concurrent === 'number');
  return { userId: user_id, expiresAt: expires_at, capabilities, limits: { per_minute, per_day, concurrent } };
}

export async function ask(baseUrl: string, key: string, dialect: Dialect, question: string, signal: AbortSignal): Promise<string> {
  const reply = parseObject(await request(`${endpoint(baseUrl)}/iqav1`, key, { question, dialect, think: false }, signal));
  check(reply.status === undefined || reply.status === 'Complete');
  check(typeof reply.answer === 'string' && reply.answer.trim());
  return reply.answer;
}

function* events(wire: string) {
  const text = wire.replace(/\r\n?/g, '\n');
  check(text.endsWith('\n\n'));
  let name = 'message';
  const data: string[] = [];
  for (const line of text.split('\n')) {
    if (!line) {
      check(data.length || name === 'message');
      if (data.length) yield { name, value: data.join('\n') };
      name = 'message';
      data.length = 0;
    } else if (line.startsWith('event:')) {
      name = line.slice(6).trim();
    } else if (line.startsWith('data:')) {
      // SSE strips only one optional space. Preserve indentation and blank lines.
      data.push(line.slice(line.startsWith('data: ') ? 6 : 5));
    }
  }
}

function warningsFrom(report: Record<string, unknown>): string[] {
  const findings = report.diagnostics ?? [];
  check(Array.isArray(findings));
  const warnings: string[] = [];
  for (const item of findings) {
    check(item && typeof item === 'object' && item.severity !== 'error');
    if (item.severity !== 'warning') continue;
    const line = item.start?.[0];
    const prefix = Number.isSafeInteger(line) && line > 0 ? 'Line ' + line + ' — ' : '';
    check(typeof item.message === 'string');
    warnings.push(prefix + item.message);
  }
  return warnings;
}

export async function draft(baseUrl: string, key: string, dialect: Dialect, prompt: string, signal: AbortSignal) {
  const base = endpoint(baseUrl);
  const { session_id } = parseObject(await request(`${base}/coding/sessions`, key, isPublic(base) ? {} : { user_id: randomUUID() }, signal));
  check(typeof session_id === 'string' && /^[\w-]+$/.test(session_id));
  const url = `${base}/coding_generic/sessions/${session_id}/stream`;
  const wire = await request(url, key, { prompt, dialect, think: false }, signal, 'text/event-stream');
  let started = false;
  let done = false;
  let valid = false;
  let warnings: string[] = [];
  let markdown = '';
  let replacement: string | undefined;
  for (const { name, value } of events(wire)) {
    check(!done);
    if (name === 'error') throw new Error('The backend could not generate a validated SPF program.');
    if (name === 'turn') {
      const turn = parseObject(value);
      check(!started && turn.session_id === session_id && turn.dialect === dialect && !turn.host_language);
      started = true;
      continue;
    }
    check(started);
    if (name === 'message') {
      check(replacement === undefined);
      markdown += value;
      valid = false;
    } else if (name === 'code') {
      const { code } = parseObject(value);
      check(typeof code === 'string');
      replacement = code;
      valid = false;
    } else if (name === 'correcting') {
      valid = false;
    } else if (name === 'validation') {
      const report = parseObject(value);
      check(report.dialect === dialect && !report.host_language);
      valid = report.valid === true && report.syntax_valid !== false;
      warnings = valid ? warningsFrom(report) : [];
    } else if (name === 'done') {
      check(value === '[DONE]');
      done = true;
    } else {
      check(name === 'sources' || name === 'thinking');
    }
  }
  check(done && valid);
  if (replacement === undefined) check(markdown.startsWith('```\n') && markdown.endsWith('\n```'));
  const code = replacement ?? markdown.slice(4, -4);
  check(code.trim() && !code.includes('\0'));
  return { code, warnings };
}
