import type * as VSCode from 'vscode';
import { ask, draft, endpoint } from './backend';
import { Dialect } from './catalog';

const maxInput = 32_000;

export function registerAssistant(
  vscode: typeof VSCode,
  context: VSCode.ExtensionContext,
  current: () => { dialect: Dialect; selection: string },
  openProgram: (selected: Dialect, content: string) => Promise<void>,
) {
  const { window, workspace } = vscode;
  const requests = new Set<AbortController>();
  context.subscriptions.push({ dispose: () => requests.forEach(request => request.abort()) });

  function register(command: string, run: (url: string, secret: string) => Promise<void>) {
    context.subscriptions.push(vscode.commands.registerCommand('siasunSpf.' + command, async () => {
      if (!workspace.isTrusted) {
        void window.showWarningMessage('Backend commands require a trusted workspace.');
        return;
      }
      const configured = workspace.getConfiguration('siasunSpf').get<string>('backendUrl');
      if (!configured) {
        const settings = 'Open Settings';
        const choice = await window.showInformationMessage('Set the SIASUN SPF backend URL to enable online assistance.', settings);
        if (choice === settings) await vscode.commands.executeCommand('workbench.action.openSettings', 'siasunSpf.backendUrl');
        return;
      }
      try {
        const url = endpoint(configured);
        await run(url, 'siasunSpf.apiKey:' + url);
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
      title: 'Set API key for ' + url,
      prompt: 'Stored in VS Code SecretStorage for this backend only.',
      password: true, ignoreFocusOut: true,
      validateInput: value => value.trim() ? undefined : 'Enter the backend API key.',
    });
    if (!key) return;
    await context.secrets.store(secret, key.trim());
    return key.trim();
  }

  register('setApiKey', async (url, secret) => {
    if (await setKey(url, secret)) void window.showInformationMessage('SPF backend API key saved.');
  });
  register('clearApiKey', async (_, secret) => {
    await context.secrets.delete(secret);
    void window.showInformationMessage('SPF backend API key cleared for this URL.');
  });

  for (const mode of ['ask', 'draft'] as const) {
    register(mode, async (url, secret) => {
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
      const only = 'Send Prompt Only';
      const include = 'Include Selection';
      const canInclude = selection.length > 0 && prompt.length + selection.length <= maxInput;
      const detail = [
        'The backend stores requests and may use an external model.',
        selection && (canInclude
          ? 'Include Selection also sends the selected ' + selection.length + ' characters.'
          : 'Selection excluded because the combined text exceeds 32,000 characters.'),
        'Prompt\n' + prompt,
      ].filter(Boolean).join('\n\n');
      const choice = await window.showWarningMessage('Send ' + dialect.toUpperCase() + ' request to ' + url + '?',
        { modal: true, detail }, only, ...(canInclude ? [include] : []));
      if (!choice) return;
      const input = choice === include ? prompt + '\n\nSelected SPF source:\n' + selection : prompt;
      const key = await context.secrets.get(secret) || await setKey(url, secret);
      if (!key) return;

      const answer = await window.withProgress({
        title, location: vscode.ProgressLocation.Notification, cancellable: true,
      }, async (_, token) => {
        const controller = new AbortController();
        requests.add(controller);
        const cancel = token.onCancellationRequested(() => controller.abort());
        const timer = setTimeout(() => controller.abort(), 180_000);
        try {
          const result = await (generate ? draft : ask)(url, key, dialect, input, controller.signal);
          if (!controller.signal.aborted) return result;
        } catch (error) {
          if (token.isCancellationRequested) return;
          if (controller.signal.aborted) throw new Error('SPF request timed out after three minutes.');
          throw error;
        } finally {
          clearTimeout(timer);
          cancel.dispose();
          requests.delete(controller);
        }
      });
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
