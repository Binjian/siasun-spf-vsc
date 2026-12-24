import type * as VSCode from 'vscode';
import { ask, draft, endpoint, getAccount, isPublic } from './backend';
import { Dialect } from './catalog';

export const maxInput = 32_000;

export function configuredBase(workspace: typeof VSCode.workspace) {
  const configured = workspace.getConfiguration('siasunSpf').get<string>('backendUrl');
  return configured?.trim() ? endpoint(configured) : undefined;
}

export function secretId(url: string) {
  return 'siasunSpf.apiKey:' + url;
}

export const retention = 'The backend stores requests and may use an external model.';

export async function confirmPrompt(
  window: typeof VSCode.window, url: string, dialect: Dialect, prompt: string, selection: string,
) {
  const only = 'Send Prompt Only';
  const include = 'Include Selection';
  const combined = prompt + '\n\nSelected SPF source:\n' + selection;
  const canInclude = selection.length > 0 && combined.length <= maxInput;
  const detail = [
    retention,
    selection && (canInclude
      ? 'Include Selection also sends the selected ' + selection.length + ' characters.'
      : 'Selection excluded because the combined text exceeds 32,000 characters.'),
    'Prompt\n' + prompt,
  ].filter(Boolean).join('\n\n');
  const choice = await window.showWarningMessage('Send ' + dialect.toUpperCase() + ' request to ' + url + '?',
    { modal: true, detail }, only, ...(canInclude ? [include] : []));
  if (choice === only) return prompt;
  if (canInclude && choice === include) return combined;
}

export function registerAssistant(
  vscode: typeof VSCode,
  context: VSCode.ExtensionContext,
  current: () => { dialect: Dialect; selection: string },
  openProgram: (selected: Dialect, content: string) => Promise<void>,
) {
  const { window, workspace } = vscode;
  const requests = new Map<AbortController, string>();
  function abortRequests(secret?: string) {
    for (const [controller, id] of requests) {
      if (!secret || secret === id) controller.abort();
    }
  }
  context.subscriptions.push(
    { dispose: () => abortRequests() },
    workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('siasunSpf.backendUrl')) abortRequests();
    }),
    context.secrets.onDidChange(event => abortRequests(event.key)),
  );

  function trusted(url: string) {
    return workspace.isTrusted && configuredBase(workspace) === url;
  }

  function register(command: string, run: (url: string, secret: string) => Promise<void>) {
    context.subscriptions.push(vscode.commands.registerCommand('siasunSpf.' + command, async () => {
      if (!workspace.isTrusted) {
        void window.showWarningMessage('Backend commands require a trusted workspace.');
        return;
      }
      try {
        const url = configuredBase(workspace);
        if (!url) {
          const settings = 'Open Settings';
          const choice = await window.showInformationMessage('Set the SIASUN SPF backend URL to enable online assistance.', settings);
          if (choice === settings) await vscode.commands.executeCommand('workbench.action.openSettings', 'siasunSpf.backendUrl');
          return;
        }
        await run(url, secretId(url));
      } catch (error) {
        void window.showErrorMessage(error instanceof Error ? error.message : 'SPF assistance failed.');
      }
    }));
  }

  async function showText(content: string) {
    const doc = await workspace.openTextDocument({ language: 'plaintext', content });
    await window.showTextDocument(doc, { preview: false, viewColumn: vscode.ViewColumn.Beside });
  }

  async function setKey(url: string, secret: string) {
    const key = await window.showInputBox({
      title: (isPublic(url) ? 'Set personal access token for ' : 'Set API key for ') + url,
      prompt: 'Stored in VS Code SecretStorage for this backend only.',
      password: true, ignoreFocusOut: true,
      validateInput: value => value.trim() ? undefined : 'Enter the backend API key.',
    });
    if (!key?.trim() || !trusted(url)) return;
    abortRequests(secret);
    await context.secrets.store(secret, key.trim());
    return key.trim();
  }

  register('setApiKey', async (url, secret) => {
    if (await setKey(url, secret)) void window.showInformationMessage('SPF backend API key saved.');
  });
  register('clearApiKey', async (_, secret) => {
    abortRequests(secret);
    await context.secrets.delete(secret);
    void window.showInformationMessage('SPF backend API key cleared for this URL.');
  });

  async function request<T>(title: string, url: string, run: (key: string, signal: AbortSignal) => Promise<T>) {
    if (!trusted(url)) return;
    const secret = secretId(url);
    let key = await context.secrets.get(secret);
    if (!trusted(url)) return;
    if (!key) key = await setKey(url, secret);
    if (!key || !trusted(url)) return;
    return window.withProgress({
      title, location: vscode.ProgressLocation.Notification, cancellable: true,
    }, async (_, token) => {
      if (token.isCancellationRequested || !trusted(url)) return;
      const controller = new AbortController();
      requests.set(controller, secret);
      const cancel = token.onCancellationRequested(() => controller.abort());
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; controller.abort(); }, 180_000);
      try {
        // Secret entry and progress setup can yield to changes in another window.
        if (await context.secrets.get(secret) !== key || !trusted(url) || controller.signal.aborted) return;
        const result = await run(key, controller.signal);
        if (await context.secrets.get(secret) === key && trusted(url) && !controller.signal.aborted) return result;
      } catch (error) {
        if (timedOut) throw new Error('SPF request timed out after three minutes.');
        if (controller.signal.aborted) return;
        throw error;
      } finally {
        clearTimeout(timer);
        cancel.dispose();
        requests.delete(controller);
      }
    });
  }

  register('testConnection', async url => {
    if (!isPublic(url)) {
      void window.showInformationMessage('Account checks need a backend URL ending in /vscode/v1. Ask and Draft remain available on legacy servers.');
      return;
    }
    const account = await request('Checking ' + url, url, (key, signal) => getAccount(url, key, signal));
    if (account) {
      void window.showInformationMessage('Connected to ' + url + ' as ' + account.userId +
        '. Token expires ' + new Date(account.expiresAt).toLocaleString() + '.');
    }
  });

  for (const mode of ['ask', 'draft'] as const) {
    register(mode, async url => {
      const { dialect, selection } = current();
      const generate = mode === 'draft';
      const title = (generate ? 'Draft a program' : 'Ask about SPF') + ' · ' + dialect.toUpperCase();
      const prompt = await window.showInputBox({
        title,
        placeHolder: generate ? 'Count three iterations without motion or I/O' : 'How do I use a conditional jump?',
        prompt: 'You can review what will be sent before continuing.',
        validateInput: value => !value.trim() || value.length > maxInput ? 'Enter 1–32,000 characters.' : undefined,
      });
      if (!prompt?.trim()) return;
      const input = await confirmPrompt(window, url, dialect, prompt, selection);
      if (!input) return;
      const answer = await request<string | Awaited<ReturnType<typeof draft>>>(title, url,
        (key, signal) => (generate ? draft : ask)(url, key, dialect, input, signal));
      if (!answer) return;
      if (typeof answer === 'string') return showText(answer);
      await openProgram(dialect, answer.code);
      const review = 'Review the draft, taught positions, frames, I/O and interlocks with a qualified engineer before controller use.';
      if (!answer.warnings.length) {
        void window.showWarningMessage(review);
        return;
      }
      const action = 'Show Warnings';
      const reviewChoice = await window.showWarningMessage('Backend warnings (' + answer.warnings.length + '). ' + review, action);
      if (reviewChoice === action) await showText(answer.warnings.join('\n'));
    });
  }
}
