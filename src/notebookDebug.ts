import * as vscode from 'vscode';
import { notebookFor, Notebooks, Session } from './notebooks';

interface Trace {
  steps: number;
  truncated: boolean;
  trace: { step: number; op: string; job: string; line: number | null }[];
}

async function query(session: Session, code: '%registers' | '%trace') {
  const kernel = session.kernel;
  if (!kernel || kernel.busy || kernel.stopped) throw new Error('Run an SPF cell first and wait for it to finish.');
  const reply = await kernel.request('execute', { code });
  if (kernel !== session.kernel) return;
  for (const item of reply.outputs) {
    if ('ename' in item) throw new Error(item.evalue);
    if ('data' in item) return item.data;
  }
}

export function registerNotebookDebug(context: vscode.ExtensionContext, books: Notebooks) {
  const { window, workspace, languages, commands } = vscode;
  const view = window.createOutputChannel('SIASUN SPF Notebook');
  const cursors = new WeakMap<Session, { last: Session['last']; record: Trace; index: number }>();

  async function inspect(command: '%registers' | '%trace') {
    const session = books.active();
    const data = await query(session, command);
    if (!data) return;
    view.clear();
    view.appendLine(vscode.workspace.asRelativePath(session.book.uri) + ' · ' + session.dialect.toUpperCase());
    view.appendLine(String(data['text/plain']));
    view.show(true);
    const result = data['application/json'];
    if (command === '%trace') cursors.set(session, { last: session.last, record: result as Trace, index: -1 });
    return result;
  }

  async function step(direction: number) {
    const session = books.active();
    if (!session.last) throw new Error('Run a fragment or SPF+ cell to record a trace first.');
    if (session.kernel?.busy) throw new Error('Wait for execution to finish.');
    if (cursors.get(session)?.last !== session.last) await inspect('%trace');
    const cursor = cursors.get(session);
    if (!cursor || session.last !== cursor.last || window.activeNotebookEditor?.notebook !== session.book) return;
    const { trace, steps, truncated } = cursor.record;
    if (!trace.length) return;
    cursor.index = Math.min(trace.length - 1, Math.max(0, cursor.index + direction));
    const row = trace[cursor.index];
    const recorded = row.job ? session.last.jobs.get(row.job) : session.last;
    const editor = window.activeNotebookEditor;
    view.appendLine('Step ' + row.step + '/' + steps + (truncated ? ' (trace truncated)' : '') + ' · ' + JSON.stringify(row));
    view.show(true);
    if (row.line && recorded) {
      const { cell, version } = recorded;
      const doc = cell.document;
      if (cell.index < 0 || doc.isClosed || version !== doc.version) {
        view.appendLine('Source changed since this step was recorded.');
      } else if (row.line <= doc.lineCount) {
        editor.selection = new vscode.NotebookRange(cell.index, cell.index + 1);
        editor.revealRange(editor.selection);
        const text = window.visibleTextEditors.find(e => e.document === doc);
        if (text) {
          const line = doc.lineAt(row.line - 1);
          text.selection = new vscode.Selection(line.range.start, line.range.end);
          text.revealRange(line.range);
        }
      }
    }
    return row;
  }

  // Static LSP features cover commands, keywords and source declarations.
  // Query only live registers in an existing idle session. Never start Python on hover.
  function runtime(doc: vscode.TextDocument, position: vscode.Position) {
    if (!workspace.isTrusted) return;
    const book = notebookFor(doc);
    const kernel = book && books.sessions.get(book)?.kernel;
    if (!kernel || kernel.busy || kernel.stopped) return;
    const code = doc.getText();
    const offset = doc.offsetAt(position);
    if (code.length > 100000 || !/\b[IR][\d\[\]]*$/i.test(code.slice(0, offset))) return;
    const cursor = [...code.slice(0, offset)].length;
    return { kernel, code, cursor, offset, version: doc.version };
  }

  const selector = { language: 'spf', scheme: 'vscode-notebook-cell' };
  context.subscriptions.push(
    view,
    commands.registerCommand('siasunSpf.showRegisters', () => inspect('%registers')),
    commands.registerCommand('siasunSpf.showTrace', () => inspect('%trace')),
    commands.registerCommand('siasunSpf.traceNext', () => step(1)),
    commands.registerCommand('siasunSpf.tracePrevious', () => step(-1)),
    languages.registerCompletionItemProvider(selector, {
      async provideCompletionItems(doc, pos, token) {
        const info = runtime(doc, pos);
        if (!info) return;
        const { kernel, code, cursor, offset, version } = info;
        const result = await kernel.request('complete', { code, cursor }).catch(() => undefined);
        if (!result || kernel.stopped || version !== doc.version || token.isCancellationRequested) return;
        const start = offset - [...code].slice(result.start, cursor).join('').length;
        return result.matches.filter(s => /^[IR](?:\[\d+\]|\d+)$/.test(s)).map(label => {
          const item = new vscode.CompletionItem(label, vscode.CompletionItemKind.Variable);
          item.detail = 'Initialized SPF register';
          item.range = new vscode.Range(doc.positionAt(start), pos);
          return item;
        });
      },
    }, '['),
    languages.registerHoverProvider(selector, {
      async provideHover(doc, pos, token) {
        const info = runtime(doc, pos);
        if (!info) return;
        const { kernel, code, cursor, version } = info;
        const result = await kernel.request('inspect', { code, cursor }).catch(() => undefined);
        if (!result || kernel.stopped || version !== doc.version || token.isCancellationRequested) return;
        if (/^[IR](?:\[\d+\]|\d+) = /.test(result.text)) {
          return new vscode.Hover(new vscode.MarkdownString().appendText('Live register · ' + result.text));
        }
      },
    }),
  );
}
