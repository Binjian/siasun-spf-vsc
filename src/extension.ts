import * as vscode from 'vscode';
import { DidChangeConfigurationNotification, LanguageClient, TransportKind } from 'vscode-languageclient/node';
import { registerAssistant } from './assistant';
import { registerBlockCompletion } from './blocks';
import type { RewritePlan } from './analysis';
import { catalog, Dialect } from './catalog';
import { registerDiff } from './diff';
import type { Edit, FormatOptions } from './formatter';
import { ConversionHistory } from './history';
import { registerSidebar } from './sidebar';
import { plusId } from './plus';
import { registerChecks } from './checks';
import { registerGuidance } from './guidance';
import { registerHostCommands } from './hostCommands';
import { registerLibraryCommands } from './libraryCommands';
import { notebookFor, registerNotebooks, Notebooks } from './notebooks';
import { registerNotebookDebug } from './notebookDebug';
import { registerNotebookConversion } from './notebookConversion';
import { registerNotebookSend } from './notebookSend';
import { registerNotebookActions } from './notebookActions';

const language = 'siasun-spf';
type Document = vscode.TextDocument;
interface FileState {
  dialect?: Dialect;
  assumed?: boolean;
  opening?: Promise<void>;
  pendingFormat?: { version: number; edits: Edit[] };
}
interface Preview {
  doc: Document;
  version: number;
  from: Dialect;
  to: Dialect;
  edit: Edit;
}

function convertedText(text: string, edit: Edit) {
  return text.slice(0, edit.start) + edit.newText + text.slice(edit.end);
}

let client: LanguageClient | undefined;
let notebookManager: Notebooks | undefined;

function settings(doc?: Document) {
  return vscode.workspace.getConfiguration('siasunSpf', doc?.uri);
}

function configuredDialect(doc?: Document): Dialect {
  return settings(doc).get('dialect') === 'rc4' ? 'rc4' : 'rc5';
}

function formatOptions(doc: Document): FormatOptions {
  const options = vscode.window.visibleTextEditors.find(editor => editor.document === doc)?.options;
  const config = vscode.workspace.getConfiguration('editor', doc);
  return {
    insertSpaces: typeof options?.insertSpaces === 'boolean' ? options.insertSpaces : config.get('insertSpaces', true),
    tabSize: typeof options?.tabSize === 'number' ? options.tabSize : config.get('tabSize', 4),
  };
}

async function applyEdits(editor: vscode.TextEditor, edits: Edit[]) {
  const doc = editor.document;
  try {
    return await editor.edit(builder => {
      for (const { start, end, newText } of edits) {
        builder.replace(new vscode.Range(doc.positionAt(start), doc.positionAt(end)), newText);
      }
    });
  } catch {
    // VS Code may have closed the editor while keeping the document open.
    return false;
  }
}

export async function activate(context: vscode.ExtensionContext) {
  const { commands, workspace, window } = vscode;
  const files = new WeakMap<Document, FileState>();
  const histories = new WeakMap<Document, ConversionHistory>();
  const previews = registerDiff<Preview>(vscode, context, 'siasun-spf-conversion');
  const status = window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  status.command = 'siasunSpf.selectDialect';
  status.name = 'SIASUN SPF dialect';

  function dialect(doc?: Document): Dialect {
    const book = doc && notebookFor(doc);
    if (book) return notebooks.dialect(book) ?? configuredDialect(doc);
    return (doc && files.get(doc)?.dialect) ?? configuredDialect(doc);
  }

  function current() {
    const editor = window.activeTextEditor;
    return editor?.document.languageId === language ? editor : undefined;
  }

  function updateStatus() {
    const editor = current();
    if (!editor) return status.hide();
    const fallback = files.get(editor.document)?.assumed;
    status.text = 'SPF ' + dialect(editor.document).toUpperCase() + (fallback ? ' (assumed)' : '');
    status.tooltip = fallback
      ? 'Could not determine the SPF dialect. Using RC5. Click to select RC4 or RC5 for this file.'
      : 'Select the controller dialect for this file';
    status.show();
  }

  // VS Code can load a document before showing it, including during activation.
  // Never dirty a background document or apply a delayed edit over new text.
  async function formatOnShow(editor: vscode.TextEditor) {
    const doc = editor.document;
    const file = files.get(doc);
    if (!file?.pendingFormat) return;
    const pending = file.pendingFormat;
    delete file.pendingFormat;
    if (!doc.isClosed && doc.version === pending.version && settings(doc).get('autoFormatOnOpen', true)) {
      await applyEdits(editor, pending.edits);
    }
  }

  async function prepare(doc: Document, file: FileState, version: number) {
    if (doc.isClosed || doc.languageId !== language) return;
    const options = settings(doc).get('autoFormatOnOpen', true) &&
      workspace.fs.isWritableFileSystem(doc.uri.scheme) !== false ? formatOptions(doc) : undefined;
    const result = await lsp.sendRequest<{ dialect?: Dialect; edits: Edit[] } | null>(
      'siasunSpf/prepareDocument', { uri: doc.uri.toString(), version, options });
    if (doc.isClosed || files.get(doc) !== file) return;
    file.dialect = result?.dialect ?? 'rc5';
    file.assumed = !result?.dialect;
    updateStatus();
    if (result?.edits.length && doc.version === version) {
      file.pendingFormat = { version, edits: result.edits };
      const editor = window.visibleTextEditors.find(e => e.document === doc);
      if (editor) await formatOnShow(editor);
    }
  }

  const lsp = new LanguageClient(language, 'SIASUN SPF', {
    module: context.asAbsolutePath('out/server.js'),
    transport: TransportKind.stdio,
  }, {
    documentSelector: [{ language }, { language: plusId }, { language: 'spf', scheme: 'vscode-notebook-cell' }],
    initializationOptions: { workspaceJobs: true, workspaceDefinitions: true },
    middleware: {
      didOpen(doc, next) {
        const sent = next(doc);
        if (doc.languageId === language && !doc.isUntitled && /\.(?:spf|txt)$/i.test(doc.uri.path) && !files.has(doc)) {
          const version = doc.version;
          const file: FileState = {};
          file.opening = sent.then(() => prepare(doc, file, version)).catch(error => {
            lsp.error('Could not prepare the SPF document.', error);
          });
          files.set(doc, file);
        }
        return sent;
      },
      workspace: {
        // Only the effective per-document language settings cross the LSP boundary.
        configuration: ({ items }) => Promise.all(items.map(async ({ section, scopeUri }) => {
          if (section !== 'siasunSpf') return null;
          const doc = workspace.textDocuments.find(d => d.uri.toString() === scopeUri);
          if (doc) await files.get(doc)?.opening;
          const config = settings(doc);
          // The target is selected only at compile time. Offer names from
          // either profile without forwarding any register or I/O mappings.
          const profiles = config.get<Record<string, { aliases?: object }>>('profiles', {});
          const profileNames = doc?.languageId === plusId || doc?.languageId === 'spf'
            ? Object.values(profiles).flatMap(p => Object.keys(p?.aliases ?? {})) : [];
          const book = doc && notebookFor(doc);
          const libraryCatalog = book ? notebooks.sessions.get(book)?.access?.catalog : doc && libraries.current(doc);
          return { dialect: dialect(doc), diagnostics: config.get('diagnostics', true), profileNames, libraryCatalog };
        })),
      },
    },
  });

  // Search lazily on CALL. No job contents cross this boundary.
  async function jobFiles(uri: string, token: vscode.CancellationToken) {
    const source = vscode.Uri.parse(uri);
    const folder = workspace.getWorkspaceFolder(source) ??
      (source.scheme === 'untitled' && workspace.workspaceFolders?.length === 1 ? workspace.workspaceFolders[0] : undefined);
    if (!folder) return [];
    const pattern = new vscode.RelativePattern(folder, '**/*.{[sS][pP][fF],[tT][xX][tT]}');
    return workspace.findFiles(pattern, undefined, 500, token);
  }
  context.subscriptions.push(
    lsp.onRequest('siasunSpf/jobNames', async ({ uri }: { uri: string }, token: vscode.CancellationToken) =>
      (await jobFiles(uri, token)).filter(file => file.toString() !== uri).map(file => file.path.split('/').pop()!)),
    lsp.onRequest('siasunSpf/jobLocations', async ({ uri }: { uri: string }, token: vscode.CancellationToken) =>
      (await jobFiles(uri, token)).map(file => file.toString())),
  );

  async function refreshSettings() {
    checks.clear();
    updateStatus();
    if (lsp.isRunning()) {
      await lsp.sendNotification(DidChangeConfigurationNotification.type, { settings: null });
    }
  }

  function followHistory(event: vscode.TextDocumentChangeEvent) {
    const { document: doc, reason } = event;
    const history = histories.get(doc);
    if (!history || !event.contentChanges.length) return;
    if (reason === undefined) return history.edited();
    const restored = history.restore(reason === vscode.TextDocumentChangeReason.Undo ? 'undo' : 'redo', doc.getText());
    if (!restored) return;
    const useDefault = restored.useDefault && restored.dialect === configuredDialect(doc);
    files.set(doc, { dialect: useDefault ? undefined : restored.dialect, assumed: restored.assumed });
    return refreshSettings();
  }

  async function applyConversion(editor: vscode.TextEditor, edit: Edit, to: Dialect, useDefault: boolean) {
    const doc = editor.document;
    const file = files.get(doc);
    const before = {
      text: doc.getText(), dialect: dialect(doc), assumed: file?.assumed, useDefault: !file?.dialect,
    };
    const expected = convertedText(before.text, edit);
    if (!await applyEdits(editor, [edit]) || doc.isClosed || doc.getText() !== expected) return false;
    const history = histories.get(doc) ?? new ConversionHistory();
    history.record(before, { text: expected, dialect: to, useDefault }, edit);
    histories.set(doc, history);
    return true;
  }

  async function conversionPlan(doc: Document, from: Dialect, version: number): Promise<RewritePlan | null> {
    const reverse = histories.get(doc)?.reverse(doc.getText(), from);
    if (reverse) return { edits: [reverse], warnings: [] };
    return lsp.sendRequest<RewritePlan | null>('siasunSpf/rewriteDialect', {
      uri: doc.uri.toString(), version, from, options: formatOptions(doc), includeDetails: true,
    });
  }

  async function explainFailure(doc: Document, message: string, problem: Extract<RewritePlan, { error: string }>) {
    const version = doc.version;
    const action = await window.showWarningMessage(message + ' ' + problem.error, 'Show Source');
    if (action && !doc.isClosed && doc.version === version) {
      const selection = new vscode.Range(doc.positionAt(problem.start), doc.positionAt(problem.end));
      await window.showTextDocument(doc, { selection });
    }
  }

  async function applyPreview() {
    const preview = previews.active();
    if (!preview) return;
    const { doc, version, from, to, edit } = preview.data;
    const valid = () => !doc.isClosed && doc.version === version && doc.languageId === language && dialect(doc) === from;
    const editor = valid() && await window.showTextDocument(doc, { preview: false });
    if (!editor || !valid()) {
      void window.showWarningMessage('The SPF source or dialect changed. Open a new conversion preview.');
      return;
    }
    if (!await applyConversion(editor, edit, to, false)) {
      void window.showWarningMessage('The editor could not apply the conversion. The dialect is unchanged.');
      return;
    }
    files.set(doc, { dialect: to });
    await refreshSettings();
    await window.tabGroups.close(preview.tab, true);
  }

  async function selectDialect(requested?: unknown) {
    const editor = current();
    if (!editor) return;
    const doc = editor.document;
    await files.get(doc)?.opening;
    if (doc.isClosed || doc.languageId !== language) return;
    const from = dialect(doc);
    const other: Dialect = from === 'rc4' ? 'rc5' : 'rc4';
    const auto = settings(doc).get('autoRewriteOnDialectChange', true);
    const choices: (vscode.QuickPickItem & { value: Dialect | 'default' | 'switchOnly' | 'preview' })[] = [
      { label: 'RC5', description: 'P[1], V, DO[1]', value: 'rc5' },
      { label: 'RC4', description: 'P1, VJ or VL, OT#1', value: 'rc4' },
      { label: 'Preview conversion to ' + other.toUpperCase(), description: 'Review changes before applying', value: 'preview' },
      { label: 'Use configured default', description: 'siasunSpf.dialect', value: 'default' },
    ];
    if (auto) choices.push({
      label: 'Use ' + other.toUpperCase() + ' without rewriting', description: 'Change language features only',
      value: 'switchOnly',
    });
    const choice = choices.find(item => item.value === requested) ?? await window.showQuickPick(choices, {
      title: 'SIASUN SPF dialect for this file until closed',
      placeHolder: auto ? 'Switching dialects will rewrite supported instructions in this file.' : undefined,
    });
    if (!choice || doc.isClosed || doc.languageId !== language || dialect(doc) !== from) return;
    const preview = choice.value === 'preview';
    const selected = choice.value === 'switchOnly' || choice.value === 'preview' ? other : choice.value;
    const to = selected === 'default' ? configuredDialect(doc) : selected;
    let converted = false;
    if (preview || (from !== to && choice.value !== 'switchOnly' && auto && doc.getText().trim())) {
      const version = doc.version;
      const plan = await conversionPlan(doc, from, version);
      if (doc.isClosed || doc.languageId !== language || dialect(doc) !== from) return;
      if (!plan || doc.version !== version) {
        void window.showWarningMessage('The SPF source changed during conversion. Select the dialect again.');
        return;
      }
      if ('error' in plan) {
        if (preview) {
          void explainFailure(doc, 'Cannot preview this conversion.', plan);
          return;
        }
        void explainFailure(doc, 'Switched to ' + to.toUpperCase() + ' without rewriting.', plan);
      } else if (preview) {
        const edit = plan.edits[0];
        if (!edit) {
          void window.showInformationMessage('No SPF source changes are needed. The dialect is unchanged.');
          return;
        }
        const title = vscode.workspace.asRelativePath(doc.uri) + ' · ' + from.toUpperCase() + ' → ' + to.toUpperCase();
        const source = doc.getText();
        await previews.show(title, source, convertedText(source, edit), from.toUpperCase(), to.toUpperCase(),
          { doc, version, from, to, edit });
        if (plan.warnings.length) void window.showWarningMessage(plan.warnings.join(' '));
        return;
      } else if (plan.edits.length) {
        converted = await applyConversion(editor, plan.edits[0], to, selected === 'default');
        if (!converted) {
          void window.showWarningMessage('The editor could not apply the conversion. The dialect is unchanged.');
          return;
        }
        if (plan.warnings.length) void window.showWarningMessage(plan.warnings.join(' '));
      }
    }
    if (!converted && from !== to) histories.delete(doc);
    files.set(doc, { dialect: selected === 'default' ? undefined : selected });
    await refreshSettings();
  }

  async function openProgram(selected: Dialect, content?: string, languageId = language) {
    const doc = await workspace.openTextDocument({ language: languageId, content: content ?? '' });
    files.set(doc, { dialect: selected });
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
    commands.registerCommand('siasunSpf.previewDialectConversion', () => selectDialect('preview')),
    commands.registerCommand('siasunSpf.applyDialectConversion', applyPreview),
    commands.registerCommand('siasunSpf.newProgram', async () => {
      const doc = current()?.document;
      if (doc) await files.get(doc)?.opening;
      await openProgram(dialect(doc));
    }),
    window.onDidChangeActiveTextEditor(updateStatus),
    window.onDidChangeVisibleTextEditors(editors => editors.forEach(formatOnShow)),
    workspace.onDidChangeTextDocument(followHistory),
    workspace.onDidCloseTextDocument(doc => {
      files.delete(doc);
      histories.delete(doc);
    }),
    workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('siasunSpf.dialect') || event.affectsConfiguration('siasunSpf.diagnostics') ||
          event.affectsConfiguration('siasunSpf.profiles')) {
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
  const checks = registerChecks(context, dialect, openProgram);
  registerHostCommands(vscode, context);
  const notebooks = notebookManager = registerNotebooks(context, () => {
    if (lsp.isRunning()) void lsp.sendNotification(DidChangeConfigurationNotification.type, { settings: null });
  });
  registerNotebookDebug(context, notebooks);
  const sourceDialect = async (doc: Document) => {
    await files.get(doc)?.opening;
    return dialect(doc);
  };
  registerNotebookConversion(vscode, context, sourceDialect, notebooks.dialect, openProgram);
  registerNotebookSend(context, notebooks, sourceDialect);
  const libraries = registerLibraryCommands(vscode, context, () => {
    if (lsp.isRunning()) return lsp.sendNotification(DidChangeConfigurationNotification.type, { settings: null });
  });
  registerNotebookActions(context, notebooks, libraries);
  registerGuidance(vscode, context, dialect, (doc, target, candidate) => lsp.sendRequest('siasunSpf/guidanceInfo', {
    uri: doc.uri.toString(), version: doc.version, dialect: target, candidate,
  }), undefined, undefined, libraries.current);
  registerBlockCompletion(vscode, context, dialect);
  registerAssistant(vscode, context, activeSource, openProgram);
  registerSidebar(vscode, context, activeSource, openProgram);
  updateStatus();
  client = lsp;
  await lsp.start();
}

export async function deactivate() {
  await notebookManager?.dispose();
  notebookManager = undefined;
  await client?.dispose();
  client = undefined;
}
