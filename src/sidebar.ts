import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type * as VSCode from 'vscode';
import { configuredBase, confirmPrompt, maxInput, secretId } from './assistant';
import { Account, getAccount, isPublic } from './backend';
import type { Dialect } from './catalog';
import { Mode, Session, Turn, WorkspaceClient } from './workspaces';

const modes = [
  { id: 'general', label: 'Knowledge base', capability: 'knowledge_base' },
] as const;
const viewId = 'siasunSpf.assistant';
type Source = () => { dialect: Dialect; selection: string; document?: VSCode.TextDocument };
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
      turns: this.turns.map(({ id, ...display }) => display),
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
      const { prompt, dialect } = data;
      if (dialect !== 'rc4' && dialect !== 'rc5') return false;
      if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > maxInput) {
        throw new Error('Enter 1–32,000 characters.');
      }
      const input = await confirmPrompt(this.vscode.window, url, dialect, prompt, this.current().selection);
      signal.throwIfAborted();
      if (!input) return false;
      this.dialect = dialect;
      if (!this.session) {
        const session = await client.create(this.mode, prompt.trim().slice(0, 60));
        signal.throwIfAborted();
        this.session = session;
      }
      const turn = await client.stream(this.mode, this.session.id, {
        prompt: input, dialect, language: this.vscode.env.language.startsWith('zh') ? 'zh' : 'en',
      }, text => {
        if (!signal.aborted) this.post({ type: 'progress', text });
      });
      signal.throwIfAborted();
      this.turns.push(turn);
      return true;
    }
    return false;
  }
}

export function registerSidebar(
  vscode: typeof VSCode, context: VSCode.ExtensionContext, current: Source,
) {
  const { window, workspace, commands } = vscode;
  context.subscriptions.push(
    commands.registerCommand('siasunSpf.openAssistant', () => commands.executeCommand(viewId + '.focus')),
    window.registerWebviewViewProvider(viewId, {
      resolveWebviewView(view) {
        const { webview } = view;
        const root = vscode.Uri.joinPath(context.extensionUri, 'media');
        webview.options = { enableScripts: true, localResourceRoots: [root] };
        const asset = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(root, name)).toString();
        const panel = new Sidebar(vscode, context.secrets, current, message => void webview.postMessage(message));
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
