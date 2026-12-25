import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import type * as VSCode from 'vscode';
import { configuredBase, confirmPrompt, maxInput, retention, secretId } from './assistant';
import { Account, getAccount, isPublic } from './backend';
import type { Dialect } from './catalog';
import { Mode, Session, Turn, WorkspaceClient } from './workspaces';

const modes = [
  { id: 'general', label: 'Knowledge base', capability: 'knowledge_base' },
  { id: 'generic', label: 'Generic coding', capability: 'coding' },
  { id: 'template', label: 'Template programming', capability: 'program_rag' },
  { id: 'analysis', label: 'Source analysis', capability: 'coding_analysis' },
] as const;
const viewId = 'siasunSpf.assistant';
type Source = () => { dialect: Dialect; selection: string; document?: VSCode.TextDocument };
type OpenProgram = (dialect: Dialect, content: string) => Promise<void>;
type Compare = (source: string, annotated: string) => Promise<void>;
type Message = Record<string, unknown>;

// The webview is a renderer. Credentials, session IDs, cursors and authoritative
// copies of the responses stay in the extension host.
export class Sidebar {
  private url?: string;
  private account?: Account;
  private mode: Mode = 'general';
  private dialect: Dialect;
  private sessions: Session[] = [];
  private cursor?: string;
  private historyOpen = false;
  private session?: Session;
  private turns: Turn[] = [];
  private pending?: AbortController;

  constructor(
    private vscode: typeof VSCode,
    private secrets: VSCode.SecretStorage,
    private current: Source,
    private post: (message: Message) => void,
    private openProgram: OpenProgram,
    private compare: Compare,
  ) {
    this.dialect = current().dialect;
  }

  private available() {
    return modes.filter(m => this.account?.capabilities.includes(m.capability));
  }

  private render(error?: string, clearPrompt = false) {
    const trusted = this.vscode.workspace.isTrusted;
    this.post({
      type: 'state', trusted, url: this.url, personal: !!this.url && isPublic(this.url),
      account: this.account, modes: this.available(), mode: this.mode, dialect: this.dialect,
      historyOpen: this.historyOpen, sessions: this.sessions.map(s => s.title),
      more: !!this.cursor, title: this.session?.title,
      turns: this.turns.map(({ id, original, annotated, ...display }) => ({
        ...display, canCompare: !!original && !!annotated && display.status === 'Complete',
      })),
      busy: !!this.pending, error, clearPrompt,
    });
  }

  private clearSession() {
    this.session = undefined;
    this.turns = [];
    this.historyOpen = false;
    this.dialect = this.current().dialect;
  }

  private select(mode: Mode) {
    this.mode = mode;
    this.sessions = [];
    this.cursor = undefined;
    this.clearSession();
  }

  dispose() {
    this.pending?.abort();
    this.pending = undefined;
  }

  reset() {
    this.dispose();
    this.select('general');
    this.account = undefined;
    this.url = undefined;
    try {
      if (this.vscode.workspace.isTrusted) this.url = configuredBase(this.vscode.workspace);
      this.render(undefined, true);
    } catch (error) {
      this.render(String(error), true);
    }
  }

  secretChanged(key: string) {
    if (this.url && key === secretId(this.url)) this.reset();
  }

  async receive(message: unknown) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) return;
    const data = message as Message;
    const { action } = data;
    if (action === 'ready') {
      if (this.url) this.render();
      else this.reset();
      return;
    }
    if (action === 'stop') this.pending?.abort();
    if (this.pending || !this.vscode.workspace.isTrusted) return;
    const { commands, workspace } = this.vscode;
    try {
      if (action === 'settings') {
        await commands.executeCommand('workbench.action.openSettings', 'siasunSpf.backendUrl');
        return;
      }
      const url = this.url;
      if (!url || url !== configuredBase(workspace)) return this.reset();
      if (action === 'setApiKey' || action === 'clearApiKey' || action === 'ask' || action === 'draft') {
        await commands.executeCommand('siasunSpf.' + action);
        return;
      }
      if (!isPublic(url)) return;
      if (action === 'connect') return await this.request(url, data);
      if (!this.account) return;
      if (action === 'mode') {
        const selected = this.available().find(m => m.id === data.mode);
        if (selected) this.select(selected.id);
        return this.render(undefined, true);
      }
      if (!this.available().some(m => m.id === this.mode)) return;
      if (action === 'new') {
        this.clearSession();
        return this.render(undefined, true);
      }
      if (action === 'closeHistory') {
        this.historyOpen = false;
        return this.render();
      }
      if (action === 'compare' && !this.historyOpen && this.mode === 'analysis') {
        const { index } = data;
        if (typeof index !== 'number' || !Number.isInteger(index)) return;
        const turn = this.turns[index];
        if (turn?.status === 'Complete' && turn.original && turn.annotated) {
          await this.compare(turn.original, turn.annotated);
        }
        return;
      }
      if (action === 'open' && !this.historyOpen) {
        const { index, program } = data;
        if (typeof index !== 'number' || typeof program !== 'number' ||
            !Number.isInteger(index) || !Number.isInteger(program)) return;
        const turn = this.turns[index];
        if (turn?.status !== 'Complete' || (this.mode !== 'generic' && this.mode !== 'template')) return;
        // Only WorkspaceClient can produce a validated program. Never trust source supplied by the view.
        const draft = turn.programs[program];
        if (!draft) return;
        await this.openProgram(turn.dialect, draft.code);
        void this.vscode.window.showWarningMessage(
          'Review taught positions, frames, I/O and interlocks with a qualified engineer before controller use.');
        return;
      }
      if (action === 'history' || action === 'more' || action === 'load' || action === 'delete' || action === 'send') {
        await this.request(url, data);
      }
    } catch (error) {
      this.render(error instanceof Error ? error.message : 'SPF assistance failed.');
    }
  }

  private async request(url: string, data: Message) {
    const controller = this.pending = new AbortController();
    const { signal } = controller;
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, 180_000);
    let clearPrompt = false;
    let error: string | undefined;
    try {
      if (data.action === 'connect') {
        this.account = undefined;
        this.select('general');
      }
      this.render();
      const token = await this.secrets.get(secretId(url));
      signal.throwIfAborted();
      if (!token) throw new Error('Set a personal access token before connecting.');
      if (data.action === 'connect') {
        const account = await getAccount(url, token, signal);
        signal.throwIfAborted();
        this.account = account;
        this.select(this.available()[0]?.id ?? 'general');
      } else {
        const client = new WorkspaceClient(url, token, signal);
        clearPrompt = await this.perform(client, url, data, signal);
      }
    } catch (reason) {
      error = reason instanceof Error ? reason.message : 'SPF request failed.';
    } finally {
      clearTimeout(timer);
      // Changing the endpoint, rotating the secret or disposing the view invalidates this entire operation.
      if (this.pending === controller) {
        this.pending = undefined;
        if (signal.aborted) error = timedOut ? 'Request timed out after three minutes.' : 'Request cancelled.';
        this.render(error, clearPrompt);
      }
    }
  }

  private async confirmAnalysis(url: string, dialect: Dialect) {
    const { selection, document } = this.current();
    if (!document) throw new Error('Open an SPF file or select SPF source in the active editor.');
    // Capture the exact text before confirmation. Do not re-read the editor after approval.
    const file = document.getText();
    const valid = (source: string) => !!source.trim() && source.length <= maxInput;
    const choices = [];
    const details = [retention, basename(document.fileName) + ' · The file name and path stay local.'];
    if (valid(selection)) {
      choices.push('Send Selection');
      details.push('Selection · ' + selection.length + ' characters');
    }
    if (valid(file)) {
      choices.push('Send Active File');
      details.push('Entire file · ' + file.length + ' characters');
    }
    if (!choices.length) throw new Error('Select 1–32,000 characters of SPF source.');
    const choice = await this.vscode.window.showWarningMessage(
      'Analyze ' + dialect.toUpperCase() + ' source on ' + url + '?',
      { modal: true, detail: details.join('\n\n') }, ...choices);
    if (!choice || !choices.includes(choice)) return;
    return {
      prompt: choice === 'Send Selection' ? selection : file, dialect, turnId: undefined,
      title: dialect.toUpperCase() + ' analysis · ' + new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC',
    };
  }

  private async prepare(client: WorkspaceClient, url: string, data: Message, signal: AbortSignal) {
    const last = this.turns.at(-1);
    const pending = this.mode === 'template' && last?.status === 'AwaitingSelection' ? last : undefined;
    const dialect = pending?.dialect ?? data.dialect;
    const prompt = pending?.prompt ?? data.prompt;
    if (dialect !== 'rc4' && dialect !== 'rc5') return;
    if (this.mode === 'analysis') return this.confirmAnalysis(url, dialect);
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > maxInput) {
      throw new Error('Enter 1–32,000 characters.');
    }
    const input = await confirmPrompt(this.vscode.window, url, dialect, prompt, pending ? '' : this.current().selection);
    signal.throwIfAborted();
    if (!input) return;
    let category: string | undefined;
    if (this.mode === 'template') {
      const labels = await client.categories(dialect);
      signal.throwIfAborted();
      const items = Object.entries(labels)
        .filter(([key]) => key && key !== 'NA')
        .map(([key, label]) => ({ label: label || key, description: key, key }));
      if (!items.length) throw new Error('No template categories available for ' + dialect.toUpperCase() + '.');
      const choice = await this.vscode.window.showQuickPick(items, {
        title: 'Choose a ' + dialect.toUpperCase() + ' template category', matchOnDescription: true,
      });
      signal.throwIfAborted();
      if (!choice) return;
      category = choice.key;
    }
    return { prompt: input, dialect, category, turnId: pending?.id, title: prompt.trim().slice(0, 60) } as const;
  }

  private async perform(client: WorkspaceClient, url: string, data: Message, signal: AbortSignal) {
    const { action, index } = data;
    if (action === 'history' || action === 'more') {
      if (action === 'more' && !this.cursor) return false;
      const page = await client.history(this.mode, action === 'more' ? this.cursor : undefined);
      signal.throwIfAborted();
      this.sessions = action === 'more' ? this.sessions.concat(page.sessions) : page.sessions;
      this.cursor = page.nextCursor;
      this.historyOpen = true;
    }
    if (action === 'load' || action === 'delete') {
      if (!this.historyOpen || typeof index !== 'number' || !Number.isInteger(index)) return false;
      const item = this.sessions[index];
      if (!item) return false;
      if (action === 'load') {
        const turns = await client.read(this.mode, item.id);
        signal.throwIfAborted();
        this.turns = turns;
        this.dialect = turns.at(-1)?.dialect ?? this.current().dialect;
        this.session = item;
        this.historyOpen = false;
        return true;
      }
      const confirm = await this.vscode.window.showWarningMessage('Delete this saved conversation from ' + url + '?',
        { modal: true, detail: item.title }, 'Delete');
      signal.throwIfAborted();
      if (confirm === 'Delete') {
        await client.remove(this.mode, item.id);
        signal.throwIfAborted();
        this.sessions.splice(index, 1);
        if (this.session?.id === item.id) {
          this.clearSession();
          this.historyOpen = true;
          return true;
        }
      }
    }
    if (action === 'send' && !this.historyOpen) {
      const input = await this.prepare(client, url, data, signal);
      signal.throwIfAborted();
      if (!input) return false;
      const { title, ...request } = input;
      this.dialect = request.dialect;
      if (!this.session) {
        const session = await client.create(this.mode, title);
        signal.throwIfAborted();
        this.session = session;
      }
      const turn = await client.stream(this.mode, this.session.id, {
        ...request, language: this.vscode.env.language.startsWith('zh') ? 'zh' : 'en',
      }, text => {
        if (!signal.aborted) this.post({ type: 'progress', text });
      });
      signal.throwIfAborted();
      if (request.turnId) this.turns.pop();
      this.turns.push(turn);
      return true;
    }
    return false;
  }
}

// Virtual text documents make both sides of the diff read-only. The submitted
// snapshot remains the baseline even if the active editor changes during analysis.
export function registerReviews(vscode: typeof VSCode, context: VSCode.ExtensionContext): Compare {
  const snapshots = new Map<string, string>();
  const scheme = 'siasun-spf-review';
  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(scheme, {
      provideTextDocumentContent: uri => snapshots.get(uri.toString()),
    }),
    vscode.workspace.onDidCloseTextDocument(document => snapshots.delete(document.uri.toString())),
  );
  return async (source, annotated) => {
    const root = scheme + ':/' + randomUUID();
    // Leave review snapshots extensionless so partial selections don't trigger SPF diagnostics.
    const left = vscode.Uri.parse(root + '/Submitted');
    const right = vscode.Uri.parse(root + '/Annotated');
    snapshots.set(left.toString(), source);
    snapshots.set(right.toString(), annotated);
    try {
      await vscode.commands.executeCommand('vscode.diff', left, right, 'SPF analysis · Submitted ↔ Annotated', { preview: false });
    } catch (error) {
      snapshots.delete(left.toString());
      snapshots.delete(right.toString());
      throw error;
    }
  };
}

export function registerSidebar(
  vscode: typeof VSCode, context: VSCode.ExtensionContext, current: Source, openProgram: OpenProgram,
) {
  const { window, workspace, commands } = vscode;
  const compare = registerReviews(vscode, context);
  context.subscriptions.push(
    commands.registerCommand('siasunSpf.openAssistant', () => commands.executeCommand(viewId + '.focus')),
    window.registerWebviewViewProvider(viewId, {
      resolveWebviewView(view) {
        const { webview } = view;
        const root = vscode.Uri.joinPath(context.extensionUri, 'media');
        webview.options = { enableScripts: true, localResourceRoots: [root] };
        const asset = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(root, name)).toString();
        const panel = new Sidebar(vscode, context.secrets, current, message => void webview.postMessage(message), openProgram, compare);
        const listeners = [
          panel,
          webview.onDidReceiveMessage(message => panel.receive(message)),
          context.secrets.onDidChange(event => panel.secretChanged(event.key)),
          workspace.onDidGrantWorkspaceTrust(() => panel.reset()),
          workspace.onDidChangeConfiguration(event => {
            if (event.affectsConfiguration('siasunSpf.backendUrl')) panel.reset();
          }),
        ];
        view.onDidDispose(() => listeners.forEach(listener => listener.dispose()));
        webview.html = readFileSync(context.asAbsolutePath('media/sidebar.html'), 'utf8')
          .replaceAll('{{nonce}}', randomBytes(18).toString('base64'))
          .replace('{{cspSource}}', webview.cspSource)
          .replace('{{css}}', asset('sidebar.css'))
          .replace('{{js}}', asset('sidebar.js'));
      },
    }, { webviewOptions: { retainContextWhenHidden: true } }),
  );
}
