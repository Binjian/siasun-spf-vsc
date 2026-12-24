import * as vscode from 'vscode';
import { DidChangeConfigurationNotification, LanguageClient, TransportKind } from 'vscode-languageclient/node';
import { registerAssistant } from './assistant';
import { catalog, Dialect } from './catalog';
import { registerSidebar } from './sidebar';

const language = 'siasun-spf';
type Document = vscode.TextDocument;
let client: LanguageClient | undefined;

function settings(doc?: Document) {
  return vscode.workspace.getConfiguration('siasunSpf', doc?.uri);
}

export async function activate(context: vscode.ExtensionContext) {
  const { commands, workspace, window } = vscode;
  const overrides = new WeakMap<Document, Dialect>();
  const status = window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  status.command = 'siasunSpf.selectDialect';
  status.name = 'SIASUN SPF dialect';
  status.tooltip = 'Select the controller dialect for this file';

  function dialect(doc?: Document): Dialect {
    return (doc && overrides.get(doc)) ?? (settings(doc).get('dialect') === 'rc4' ? 'rc4' : 'rc5');
  }

  function current() {
    const editor = window.activeTextEditor;
    return editor?.document.languageId === language ? editor : undefined;
  }

  function updateStatus() {
    const editor = current();
    if (!editor) return status.hide();
    status.text = 'SPF ' + dialect(editor.document).toUpperCase();
    status.show();
  }

  client = new LanguageClient(language, 'SIASUN SPF', {
    module: context.asAbsolutePath('out/server.js'),
    transport: TransportKind.stdio,
  }, {
    documentSelector: [{ language }],
    middleware: {
      workspace: {
        // Only the effective per-document language settings cross the LSP boundary.
        configuration: ({ items }) => items.map(({ section, scopeUri }) => {
          if (section !== 'siasunSpf') return null;
          const doc = workspace.textDocuments.find(d => d.uri.toString() === scopeUri);
          return { dialect: dialect(doc), diagnostics: settings(doc).get('diagnostics', true) };
        }),
      },
    },
  });

  async function refreshSettings() {
    updateStatus();
    if (client?.isRunning()) {
      await client.sendNotification(DidChangeConfigurationNotification.type, { settings: null });
    }
  }

  async function selectDialect() {
    const doc = current()?.document;
    if (!doc) return;
    const choice = await window.showQuickPick([
      { label: 'RC5', description: 'P[1], V, DO[1]', value: 'rc5' as const },
      { label: 'RC4', description: 'P1, VJ or VL, OT#1', value: 'rc4' as const },
      { label: 'Use configured default', description: 'siasunSpf.dialect', value: undefined },
    ], { title: 'SIASUN SPF dialect for this file until closed' });
    if (!choice || doc.isClosed) return;
    if (choice.value) overrides.set(doc, choice.value);
    else overrides.delete(doc);
    await refreshSettings();
  }

  async function openProgram(selected: Dialect, content?: string) {
    const doc = await workspace.openTextDocument({ language, content: content ?? '' });
    overrides.set(doc, selected);
    await refreshSettings();
    const editor = await window.showTextDocument(doc, { preview: false });
    if (content === undefined) {
      const starter = catalog(selected).find(entry => entry.label === 'PROGRAM')!;
      await editor.insertSnippet(new vscode.SnippetString(starter.snippet));
    }
  }

  context.subscriptions.push(
    status,
    commands.registerCommand('siasunSpf.selectDialect', selectDialect),
    commands.registerCommand('siasunSpf.newProgram', () => openProgram(dialect(current()?.document))),
    window.onDidChangeActiveTextEditor(updateStatus),
    workspace.onDidCloseTextDocument(doc => overrides.delete(doc)),
    workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('siasunSpf.dialect') || event.affectsConfiguration('siasunSpf.diagnostics')) {
        return refreshSettings();
      }
    }),
  );

  function activeSource() {
    const editor = current();
    return {
      dialect: dialect(editor?.document), selection: editor?.document.getText(editor.selection) ?? '',
      document: editor?.document,
    };
  }
  registerAssistant(vscode, context, activeSource, openProgram);
  registerSidebar(vscode, context, activeSource, openProgram);
  updateStatus();
  await client.start();
}

export async function deactivate() {
  await client?.dispose();
  client = undefined;
}
