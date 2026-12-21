import * as vscode from 'vscode';
import { Analysis, createAnalyzer, Span } from './analysis';
import { registerAssistant } from './assistant';
import { catalog, Dialect, snippetExample } from './catalog';

const language = 'siasun-spf';
type Document = vscode.TextDocument;

function range(doc: Document, span: Span) {
  return new vscode.Range(doc.positionAt(span.start), doc.positionAt(span.end));
}

function settings(doc?: Document) {
  return vscode.workspace.getConfiguration('siasunSpf', doc?.uri);
}

export async function activate(context: vscode.ExtensionContext) {
  const { commands, languages, workspace, window } = vscode;
  const analyzer = await createAnalyzer();
  const overrides = new WeakMap<Document, Dialect>();
  const cache = new WeakMap<Document, { version: number; dialect: Dialect; analysis: Analysis }>();
  const timers = new Map<Document, NodeJS.Timeout>();
  const diagnostics = languages.createDiagnosticCollection(language);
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

  function analyze(doc: Document) {
    const selected = dialect(doc);
    const entry = cache.get(doc);
    if (entry?.version === doc.version && entry.dialect === selected) return entry.analysis;
    const analysis = analyzer.analyze(doc.getText(), selected);
    cache.set(doc, { version: doc.version, dialect: selected, analysis });
    return analysis;
  }

  function cancel(doc: Document) {
    clearTimeout(timers.get(doc));
    timers.delete(doc);
  }

  function check(doc: Document) {
    if (doc.languageId !== language || doc.isClosed) return;
    cancel(doc);
    if (!settings(doc).get('diagnostics', true)) return diagnostics.delete(doc.uri);
    const source = 'SIASUN ' + dialect(doc).toUpperCase();
    diagnostics.set(doc.uri, analyze(doc).issues.slice(0, 100).map(issue => {
      const severity = issue.kind === 'syntax' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning;
      const diagnostic = new vscode.Diagnostic(range(doc, issue), issue.message, severity);
      diagnostic.source = source;
      diagnostic.code = issue.kind;
      return diagnostic;
    }));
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
    updateStatus();
    check(doc);
  }

  async function openProgram(selected: Dialect, content?: string) {
    const doc = await workspace.openTextDocument({ language, content: content ?? '' });
    overrides.set(doc, selected);
    const editor = await window.showTextDocument(doc, { preview: false });
    if (content === undefined) {
      const starter = catalog(selected).find(entry => entry.label === 'PROGRAM')!;
      await editor.insertSnippet(new vscode.SnippetString(starter.snippet));
    }
    updateStatus();
    check(doc);
  }

  function ignored(doc: Document, position: vscode.Position) {
    const offset = doc.offsetAt(position);
    return analyze(doc).ignored.some(span => offset >= span.start && offset < span.end);
  }

  context.subscriptions.push(
    analyzer, status, diagnostics, { dispose: () => timers.forEach(clearTimeout) },
    commands.registerCommand('siasunSpf.selectDialect', selectDialect),
    commands.registerCommand('siasunSpf.newProgram', () => openProgram(dialect(current()?.document))),
    window.onDidChangeActiveTextEditor(updateStatus),
    workspace.onDidOpenTextDocument(check),
    workspace.onDidChangeTextDocument(({ document: doc }) => {
      if (doc.languageId !== language) return;
      cancel(doc);
      timers.set(doc, setTimeout(() => check(doc), 200));
    }),
    workspace.onDidCloseTextDocument(doc => {
      cancel(doc);
      diagnostics.delete(doc.uri);
      overrides.delete(doc);
      cache.delete(doc);
    }),
    workspace.onDidChangeConfiguration(event => {
      if (!event.affectsConfiguration('siasunSpf')) return;
      workspace.textDocuments.forEach(check);
      updateStatus();
    }),
    languages.registerCompletionItemProvider(language, {
      provideCompletionItems(doc, position) {
        const prefix = doc.lineAt(position).text.slice(0, position.character);
        if (!/^\s*\w*$/.test(prefix) || ignored(doc, position)) return [];
        const selected = dialect(doc);
        return catalog(selected).filter(entry => entry.snippet).map(entry => {
          const item = new vscode.CompletionItem(entry.label, vscode.CompletionItemKind.Snippet);
          item.detail = selected.toUpperCase() + ' · ' + entry.description;
          item.insertText = new vscode.SnippetString(entry.snippet);
          return item;
        });
      },
    }),
    languages.registerHoverProvider(language, {
      provideHover(doc, position) {
        const word = doc.getWordRangeAtPosition(position, /[A-Za-z_][\w#]*/);
        if (!word || ignored(doc, position)) return;
        const key = doc.getText(word).replace(/#?\d+$/, '').toUpperCase();
        const selected = dialect(doc);
        const entry = catalog(selected).find(item => item.label === key);
        if (!entry) return;
        const help = new vscode.MarkdownString();
        help.appendMarkdown('**' + entry.label + '** · ' + selected.toUpperCase() + '\n\n');
        help.appendText(entry.description);
        if (entry.snippet) help.appendCodeblock(snippetExample(entry.snippet), language);
        return new vscode.Hover(help, word);
      },
    }),
    languages.registerDefinitionProvider(language, {
      provideDefinition(doc, position) {
        const offset = doc.offsetAt(position);
        const { labels } = analyze(doc);
        const target = labels.find(label => label.start <= offset && offset < label.end);
        if (!target) return;
        return labels.filter(label => label.definition && label.name === target.name)
          .map(label => new vscode.Location(doc.uri, range(doc, label)));
      },
    }),
    languages.registerDocumentSymbolProvider(language, {
      provideDocumentSymbols(doc) {
        return analyze(doc).labels.filter(label => label.definition).map(label => {
          const span = range(doc, label);
          return new vscode.DocumentSymbol(doc.getText(span), 'Label', vscode.SymbolKind.Key, span, span);
        });
      },
    }),
  );

  registerAssistant(vscode, context, () => {
    const editor = current();
    return { dialect: dialect(editor?.document), selection: editor?.document.getText(editor.selection) ?? '' };
  }, openProgram);
  workspace.textDocuments.forEach(check);
  updateStatus();
}
