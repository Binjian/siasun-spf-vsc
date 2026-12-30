import * as path from 'node:path';
import * as vscode from 'vscode';
import type { registerLibraryCommands } from './libraryCommands';
import { reviewAccess } from './notebookAccess';
import { notebookPython, Notebooks } from './notebooks';
import { insertCell } from './notebookSend';

export function registerNotebookActions(
  context: vscode.ExtensionContext, books: Notebooks, libraries: ReturnType<typeof registerLibraryCommands>,
) {
  const { commands, window, workspace } = vscode;
  let ticket = 0;
  async function configure() {
    const original = books.active();
    const { book, dialect } = original;
    const request = ++ticket;
    const valid = () => request === ticket && books.sessions.get(book) === original &&
      window.activeNotebookEditor?.notebook === book && !book.isClosed;
    const access = await reviewAccess(vscode, notebookPython(book), dialect, libraries.reviewed(dialect), valid);
    if (!access || !valid()) return;
    const session = books.reset(book, access);
    const manifest = access.permissions.manifest;
    if (manifest) {
      const watcher = workspace.createFileSystemWatcher(new vscode.RelativePattern(path.dirname(manifest), '**/*'));
      const changed = (uri: vscode.Uri) => {
        if (books.sessions.get(book) !== session) return;
        if (!Object.hasOwn(access.hashes!, uri.fsPath) && !/\.(?:h|hh|hpp|hxx|inc|inl|toml|dll|so(?:\.\d+)*|dylib|lib|a)$/i.test(uri.fsPath)) return;
        books.reset(book);
        void window.showWarningMessage('SDK files changed. The SPF notebook session and permissions were cleared.');
      };
      session.disposables.push(watcher, watcher.onDidCreate(changed), watcher.onDidChange(changed),
        watcher.onDidDelete(changed));
    }
    void window.showInformationMessage('SPF permissions applied to this notebook. Run %hosts or %libraries to inspect them.');
  }

  async function prompt() {
    const session = books.active();
    const names = session.access?.permissions.libraries ?? [];
    const language = await window.showQuickPick(['SPF', 'SPF+'], { title: 'Insert an offline guidance prompt' });
    if (!language) return;
    let header = language === 'SPF' ? '%%generate' : '%%generate_plus';
    if (language === 'SPF+' && names.length) {
      const selected = await window.showQuickPick(names, {
        title: 'Include approved SDK signatures · leave empty for ordinary SPF+', canPickMany: true,
      });
      if (!selected) return;
      if (selected.length) header += ' --libraries ' + selected.join(',') + ' --format source';
    }
    const register = session.dialect === 'rc4' ? 'I1' : 'I[1]';
    const input = await window.showInputBox({
      title: 'Describe the change. Run the new cell to generate a draft for review.',
      placeHolder: 'Set ' + register + ' to 2',
    });
    if (input?.trim()) await insertCell(books, session, header + '\n' + input);
  }

  async function copyDraft() {
    const session = books.active();
    const draft = session.draft;
    if (!draft || draft.cell.index < 0 || draft.cell.document.version !== draft.version) {
      throw new Error('Run a guidance cell in this session before copying its draft.');
    }
    await insertCell(books, session, draft.source);
  }

  context.subscriptions.push(
    commands.registerCommand('siasunSpf.configureNotebook', configure),
    commands.registerCommand('siasunSpf.insertGuidance', prompt),
    commands.registerCommand('siasunSpf.copyNotebookDraft', copyDraft),
  );
}
