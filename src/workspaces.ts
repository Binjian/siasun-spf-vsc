import { Draft, validated } from './backend';
import type { Dialect } from './catalog';
import { check, endpoint, events, identifier, isPublic, json, parse, record } from './transport';

export type Mode = 'general' | 'generic' | 'template' | 'analysis';
export interface Session { id: string; title: string }
export interface Turn {
  id: string;
  prompt: string;
  text: string;
  status: 'Complete' | 'Partial' | 'AwaitingSelection';
  dialect: Dialect;
  sources: string[];
  programs: { code: string; warnings: string[] }[];
  category?: string;
  original?: string;
  annotated?: string;
}

interface Input {
  prompt: string;
  dialect: Dialect;
  category?: string;
  turnId?: string;
  filename?: string;
  language?: 'en' | 'zh';
}

const routes = {
  general: { sessions: '/knowledge_base', stream: '/knowledge_base' },
  generic: { sessions: '/coding', stream: '/coding_generic' },
  template: { sessions: '/program_rag', stream: '/coding_template' },
  analysis: { sessions: '/coding_analysis', stream: '/coding_analysis' },
};

function session(value: unknown): Session {
  const { session_id, title } = record(value);
  check(typeof title === 'string');
  return { id: identifier(session_id), title };
}

function sources(value: unknown): string[] {
  if (value == null) return [];
  check(Array.isArray(value));
  return value.map((item, index) => {
    const source = record(item);
    const number = Number.isSafeInteger(source.number) ? source.number : index + 1;
    const title = typeof source.title === 'string' ? source.title : '';
    const page = Number.isSafeInteger(source.page) ? 'p. ' + source.page : '';
    const excerpt = typeof source.excerpt === 'string' ? source.excerpt : '';
    return ['[E' + number + ']', title, page, excerpt].filter(Boolean).join(' ');
  });
}

function addProgram(turn: Turn, item: Record<string, unknown>) {
  if (turn.status !== 'Complete' || item.host_language || item.dialect !== turn.dialect) return;
  // Invalid examples can remain in the transcript but must never become editor actions.
  try {
    turn.programs.push(validated(item.code, item.validation, turn.dialect));
  } catch {
    return;
  }
}

function addSnippets(turn: Turn, snippets: unknown) {
  check(Array.isArray(snippets));
  for (const value of snippets) {
    const item = record(value);
    if (typeof item.template_code === 'string' && !turn.text.includes(item.template_code)) {
      turn.text += '\n\n' + item.template_code;
    }
    if (!item.explanation_error) addProgram(turn, item);
  }
}

// The analysis service may add full-line comments. Check the actual text
// so a malformed annotation cannot replace an instruction or alter line endings.
function checkAnnotations(original: string, annotated: string) {
  let offset = 0;
  for (const [line] of annotated.matchAll(/[^\n]*\n|[^\n]+$/g)) {
    if (original.startsWith(line, offset)) {
      offset += line.length;
    } else {
      check(/^[ \t]*\/\/[^\r\n]*\r?\n$/.test(line));
    }
  }
  check(offset === original.length);
}

function analysis(turn: Turn, item: Record<string, unknown>) {
  const { original_code, annotated_code, analysis, validation } = item;
  check(typeof original_code === 'string' && original_code.trim() && typeof analysis === 'string');
  turn.prompt = original_code;
  turn.text = analysis;
  if (turn.status === 'Complete') {
    check(typeof annotated_code === 'string' && annotated_code.trim() && analysis.trim() && !item.error);
    checkAnnotations(original_code, annotated_code);
    turn.original = original_code;
    turn.annotated = annotated_code;
  }
  const report = record(validation ?? {});
  check(report.dialect === undefined || report.dialect === turn.dialect);
  const diagnostics = report.diagnostics ?? [];
  check(Array.isArray(diagnostics));
  for (const diagnostic of diagnostics) {
    const { message, start } = record(diagnostic);
    if (typeof message !== 'string') continue;
    const line = Array.isArray(start) && Number.isSafeInteger(start[0]) ? 'Line ' + start[0] + ' — ' : '';
    turn.text += '\n' + line + message;
  }
}

function savedTurn(mode: Mode, session: string, value: unknown): Turn {
  const item = record(value);
  const { id, session_id, status, dialect, category, prompt, code } = item;
  check(session_id === session && (dialect === 'rc4' || dialect === 'rc5'));
  check(status === 'Complete' || status === 'Partial' || (mode === 'template' && status === 'AwaitingSelection'));
  const turn: Turn = {
    id: identifier(id), prompt: '', text: '', status, dialect, sources: sources(item.sources), programs: [],
  };
  if (typeof category === 'string') turn.category = category;
  if (mode === 'analysis') {
    analysis(turn, item);
  } else {
    check(typeof prompt === 'string' && typeof code === 'string');
    turn.prompt = prompt;
    turn.text = code;
    if (mode === 'generic') addProgram(turn, item);
    if (mode === 'template') addSnippets(turn, item.snippets ?? []);
  }
  return turn;
}

function payload(mode: Mode, input: Input) {
  const { prompt, dialect, category, turnId } = input;
  check((dialect === 'rc4' || dialect === 'rc5') && prompt.trim());
  const selectors = { dialect, category: 'NA', resolve_selectors: 'na' };
  if (mode === 'analysis') {
    check(!input.filename || !/[\\/]/.test(input.filename));
    return { code: prompt, ...selectors, language: input.language ?? 'en', filename: input.filename };
  }
  if (mode === 'template') {
    check(category && category !== 'NA');
    return { prompt, dialect, category, think: false,
      selection_action: turnId ? { turn_id: identifier(turnId) } : undefined };
  }
  return { prompt, ...selectors, think: false };
}

export class WorkspaceClient {
  private readonly base: string;

  constructor(baseUrl: string, private readonly key: string, private readonly signal: AbortSignal) {
    this.base = endpoint(baseUrl);
    if (!isPublic(this.base)) throw new Error('Conversations require a backend URL ending in /vscode/v1.');
  }

  private request(mode: Mode, path: string, method = 'GET', body?: object) {
    return json(this.base + routes[mode].sessions + path, this.key, this.signal, method, body);
  }

  async history(mode: Mode, cursor?: string): Promise<{ sessions: Session[]; nextCursor?: string }> {
    const path = '/session-history?limit=8' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
    const { sessions, next_cursor } = record(await this.request(mode, path));
    check(Array.isArray(sessions) && (next_cursor == null || typeof next_cursor === 'string'));
    return { sessions: sessions.map(session), nextCursor: next_cursor ?? undefined };
  }

  async create(mode: Mode, title: string): Promise<Session> {
    return session(await this.request(mode, '/sessions', 'POST', { title }));
  }

  async read(mode: Mode, id: string): Promise<Turn[]> {
    const path = '/sessions/' + identifier(id);
    if (mode !== 'template') {
      const turns = await this.request(mode, path + '/turns');
      check(Array.isArray(turns));
      return turns.map(value => savedTurn(mode, id, value));
    }
    const summaries = await this.request(mode, path + '/turn-summaries');
    check(Array.isArray(summaries));
    const turns: Turn[] = [];
    for (const summary of summaries) {
      const turnId = identifier(record(summary).id);
      const turn = savedTurn(mode, id, await this.request(mode, path + '/turns/' + turnId));
      check(turn.id === turnId);
      turns.push(turn);
    }
    return turns;
  }

  async remove(mode: Mode, id: string): Promise<void> {
    await this.request(mode, '/sessions/' + identifier(id), 'DELETE');
  }

  async categories(dialect: Dialect): Promise<Record<string, string>> {
    check(dialect === 'rc4' || dialect === 'rc5');
    const labels = record(await this.request('template', '/categories?dialect=' + dialect));
    check(Object.values(labels).every(label => typeof label === 'string'));
    return labels as Record<string, string>;
  }

  async stream(mode: Mode, id: string, input: Input, onUpdate: (text: string) => void): Promise<Turn> {
    const route = routes[mode];
    const draft = new Draft();
    const { prompt, dialect } = input;
    let turn: Turn | undefined;
    let result: Turn | undefined;
    let snippets: unknown;
    for await (const { name, value } of events(this.base, this.key, this.signal, route.sessions, route.stream, id, payload(mode, input))) {
      if (name === 'turn') {
        const meta = record(parse(value));
        check(!turn && meta.session_id === id && !meta.host_language);
        check(meta.dialect === dialect || (mode === 'analysis' && meta.dialect === undefined));
        check(!input.turnId || input.turnId === meta.turn_id);
        const pending = mode === 'template' && meta.status === 'AwaitingSelection';
        check(pending || meta.status === undefined || meta.status === 'Complete');
        if (mode === 'template' && !pending) check(meta.category === input.category);
        turn = { id: identifier(meta.turn_id), prompt, dialect, text: '', programs: [], sources: [],
          status: pending ? 'AwaitingSelection' : 'Complete' };
        if (typeof meta.category === 'string') turn.category = meta.category;
        continue;
      }
      check(turn && !result);
      if (name === 'sources') {
        const data = record(parse(value));
        check(data.session_id === id && data.turn_id === turn.id);
        turn.sources = sources(data.sources);
      } else if (mode === 'generic') {
        draft.update(name, value);
        if (name !== 'message') onUpdate(name === 'correcting' ? 'Correcting program…' : 'Validating program…');
      } else if (mode === 'analysis') {
        if (name === 'progress') {
          const { phase, completed, total } = record(parse(value));
          check(typeof phase === 'string' && ['parsing', 'retrieval', 'explanation', 'comments'].includes(phase));
          check(Number.isSafeInteger(completed) && Number.isSafeInteger(total));
          onUpdate(phase + (total ? ' ' + completed + '/' + total : '') + '…');
        } else {
          check(name === 'result');
          result = savedTurn(mode, id, parse(value));
          check(result.id === turn.id && result.dialect === dialect && result.prompt === prompt);
        }
      } else if (name === 'message') {
        check(snippets === undefined);
        turn.text += value;
        onUpdate(turn.text);
      } else {
        check(name === 'snippets' && snippets === undefined && turn.status === 'Complete');
        snippets = parse(value);
      }
    }
    check(turn);
    if (mode === 'analysis') {
      check(result);
      return result;
    }
    if (mode === 'generic') {
      const program = draft.finish(dialect);
      turn.text = program.code;
      turn.programs.push(program);
    } else {
      check(turn.text.trim());
      if (mode === 'template' && turn.status === 'Complete') addSnippets(turn, snippets);
    }
    return turn;
  }
}
