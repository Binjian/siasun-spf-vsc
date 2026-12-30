import * as vscode from 'vscode';
import type { Dialect } from './catalog';
import type { Notebooks, Session } from './notebooks';
import { sourceToCell } from './notebookConversion';

export async function insertCell(books: Notebooks, session: Session, code: string) {
  const { book } = session;
  const valid = () => !book.isClosed && books.sessions.get(book) === session;
  if (!valid()) return;
  const index = book.cellCount;
  const change = new vscode.WorkspaceEdit();
  change.set(book.uri, [vscode.NotebookEdit.insertCells(index, [
    new vscode.NotebookCellData(vscode.NotebookCellKind.Code, code, 'spf'),
  ])]);
  if (!await vscode.workspace.applyEdit(change) || !valid() || index >= book.cellCount) return;
  const cell = book.cellAt(index);
  const version = cell.document.version;
  const editor = await vscode.window.showNotebookDocument(book, { preview: false });
  if (!valid() || version !== cell.document.version || cell.index < 0 ||
      cell.document.getText().replace(/\r\n/g, '\n') !== code.replace(/\r\n/g, '\n')) return;
  editor.selection = new vscode.NotebookRange(cell.index, cell.index + 1);
  editor.revealRange(editor.selection);
  return cell;
}

export function registerNotebookSend(
  context: vscode.ExtensionContext, books: Notebooks, dialect: (doc: vscode.TextDocument) => Promise<Dialect>,
) {
  const { window, commands, workspace } = vscode;
  context.subscriptions.push(commands.registerCommand('siasunSpf.sendToNotebook', async () => {
    const editor = window.activeTextEditor;
    if (!editor || !workspace.isTrusted || editor.document.uri.scheme === 'vscode-notebook-cell') return;
    const { document: doc, selection } = editor;
    const version = doc.version;
    const code = sourceToCell(doc.getText(selection.isEmpty ? undefined : selection), doc.languageId);
    const target = await dialect(doc);
    const candidates = [...books.sessions.values()].filter(s => s.dialect === target);
    if (!candidates.length) throw new Error('Select a local SIASUN SPF ' + target.toUpperCase() + ' kernel in a notebook first.');
    const choice = await window.showQuickPick(candidates.flatMap(session => [false, true].map(run => ({
      label: workspace.asRelativePath(session.book.uri), description: run ? 'Append and run' : 'Append for review',
      detail: session.book.uri.toString(), session, run,
    }))), { title: 'Send ' + (selection.isEmpty ? 'source' : 'selection') + ' to ' + target.toUpperCase() });
    if (!choice || doc.isClosed || version !== doc.version || !workspace.isTrusted || await dialect(doc) !== target) return;
    const cell = await insertCell(books, choice.session, code);
    if (cell && choice.run) await choice.session.run([cell]);
  }));
}
