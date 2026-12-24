import { randomUUID } from 'node:crypto';
import type { Dialect } from './catalog';
import { check, endpoint, events, identifier, isPublic, json, parse, record } from './transport';

export { endpoint, isPublic };

export interface Account {
  userId: string;
  expiresAt: string;
  capabilities: string[];
  limits: { per_minute: number; per_day: number; concurrent: number };
}

export async function getAccount(baseUrl: string, key: string, signal: AbortSignal): Promise<Account> {
  const base = endpoint(baseUrl);
  if (!isPublic(base)) throw new Error('Account access requires a backend URL ending in /vscode/v1.');
  const account = record(await json(base + '/me', key, signal));
  const { user_id, expires_at, capabilities, limits } = account;
  check(typeof user_id === 'string' && user_id.trim() && typeof expires_at === 'string' && Number.isFinite(Date.parse(expires_at)));
  check(Array.isArray(capabilities) && capabilities.every(name => typeof name === 'string'));
  check(limits && typeof limits === 'object' && 'per_minute' in limits && 'per_day' in limits && 'concurrent' in limits);
  const { per_minute, per_day, concurrent } = limits;
  check(typeof per_minute === 'number' && typeof per_day === 'number' && typeof concurrent === 'number');
  return { userId: user_id, expiresAt: expires_at, capabilities, limits: { per_minute, per_day, concurrent } };
}

export async function ask(baseUrl: string, key: string, dialect: Dialect, question: string, signal: AbortSignal): Promise<string> {
  const reply = record(await json(`${endpoint(baseUrl)}/iqav1`, key, signal, 'POST', { question, dialect, think: false }));
  check(reply.status === 'Complete' || (!isPublic(baseUrl) && reply.status === undefined));
  check(typeof reply.answer === 'string' && reply.answer.trim());
  return reply.answer;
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

export function validated(code: unknown, validation: unknown, dialect: Dialect) {
  const report = record(validation);
  check(report.dialect === dialect && !report.host_language && report.valid === true && report.syntax_valid !== false);
  check(typeof code === 'string' && code.trim() && !code.includes('\0'));
  return { code, warnings: warningsFrom(report) };
}

export class Draft {
  private markdown = '';
  private replacement?: string;
  private validation?: unknown;
  private correcting = false;

  update(name: string, value: string) {
    this.validation = undefined;
    if (name === 'message') {
      check(this.replacement === undefined);
      this.markdown += value;
    } else if (name === 'code') {
      const { code } = record(parse(value));
      check(typeof code === 'string');
      this.replacement = code;
      this.correcting = false;
    } else if (name === 'validation') {
      this.validation = parse(value);
    } else {
      check(name === 'correcting');
      this.correcting = true;
    }
  }

  finish(dialect: Dialect) {
    check(!this.correcting);
    if (this.replacement === undefined) check(this.markdown.startsWith('```\n') && this.markdown.endsWith('\n```'));
    return validated(this.replacement ?? this.markdown.slice(4, -4), this.validation, dialect);
  }
}

export async function draft(baseUrl: string, key: string, dialect: Dialect, prompt: string, signal: AbortSignal) {
  const base = endpoint(baseUrl);
  const body = isPublic(base) ? {} : { user_id: randomUUID() };
  const session = identifier(record(await json(base + '/coding/sessions', key, signal, 'POST', body)).session_id);
  return draftInSession(base, key, dialect, prompt, signal, session);
}

export async function draftInSession(baseUrl: string, key: string, dialect: Dialect, prompt: string, signal: AbortSignal, session: string) {
  const base = endpoint(baseUrl);
  const result = new Draft();
  let started = false;
  const request = { prompt, dialect, think: false };
  for await (const { name, value } of events(base, key, signal, '/coding', '/coding_generic', session, request)) {
    if (name === 'turn') {
      const turn = record(parse(value));
      check(!started && turn.session_id === session && turn.dialect === dialect && !turn.host_language);
      started = true;
    } else {
      check(started);
      if (name !== 'sources') result.update(name, value);
    }
  }
  return result.finish(dialect);
}
