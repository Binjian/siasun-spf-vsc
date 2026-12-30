import { randomUUID } from 'node:crypto';
import type * as VSCode from 'vscode';

// Both sides are read-only snapshots. Extensionless URIs keep partial
// selections and conversion candidates out of SPF detection and formatting.
export function registerDiff<T>(vscode: typeof VSCode, context: VSCode.ExtensionContext, scheme: string) {
  const snapshots = new Map<string, { text: string; data?: T }>();
  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(scheme, {
      provideTextDocumentContent: uri => snapshots.get(uri.toString())?.text,
    }),
    vscode.workspace.onDidCloseTextDocument(doc => snapshots.delete(doc.uri.toString())),
  );

  async function show(title: string, before: string, after: string, from: string, to: string, data?: T) {
    const root = scheme + ':/' + randomUUID();
    const left = vscode.Uri.parse(root + '/' + from);
    const right = vscode.Uri.parse(root + '/' + to);
    snapshots.set(left.toString(), { text: before });
    snapshots.set(right.toString(), { text: after, data });
    try {
      await vscode.commands.executeCommand('vscode.diff', left, right, title, { preview: false });
    } catch (error) {
      snapshots.delete(left.toString());
      snapshots.delete(right.toString());
      throw error;
    }
  }

  function active() {
    const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
    if (!(tab?.input instanceof vscode.TabInputTextDiff)) return;
    const data = snapshots.get(tab.input.modified.toString())?.data;
    if (data !== undefined) return { tab, data };
  }
  return { show, active };
}
