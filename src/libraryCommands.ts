import * as path from 'node:path';
import type * as VSCode from 'vscode';
import type { Dialect } from './catalog';
import { LibraryCatalog, LibraryReport, LibraryRequest, runLibraryTool } from './editorTools';
import { sourceRange } from './hostCommands';
import { libraryCatalog, signature } from './libraryLanguage';
import { plusId } from './plus';

type Document = VSCode.TextDocument;
type Review = {
  manifest: string;
  link: 'static' | 'dynamic';
  catalog: LibraryCatalog;
  dialect: Dialect;
  watcher: VSCode.FileSystemWatcher;
  files: readonly string[];
};
const title = 'SIASUN SPF+ Libraries';

function affectsSdk(file: string, paths: readonly string[]) {
  return paths.some(s => file === s || file.startsWith(s + path.sep));
}

export function describe(catalog: LibraryCatalog) {
  return Object.entries(catalog).flatMap(([owner, lib]) => [
    owner + ' · ' + lib.language + ' · ' + lib.link,
    ...Object.entries(lib.functions).map(([name, fn]) => '  ' + signature(owner, name, fn).label),
  ]).join('\n');
}

function trace(report: LibraryReport) {
  return [
    'Offline VM · ' + report.steps + ' steps',
    ...(report.trace ?? []).map(item => '  Line ' + item.line + ' · ' + item.destination + ' = ' +
      item.name + '(' + item.arguments.map(v => JSON.stringify(v)).join(', ') + ') → ' + JSON.stringify(item.result) +
      (item.inout ? ' · INOUT ' + JSON.stringify(item.inout) : '')),
    'Registers · ' + JSON.stringify(report.registers),
  ].join('\n');
}

export function registerLibraryCommands(
  vscode: typeof VSCode, context: VSCode.ExtensionContext, refresh: () => void | Promise<void>, tool = runLibraryTool,
) {
  const { commands, window, workspace } = vscode;
  const reviews = new Map<Document, Review>();
  const diagnostics = vscode.languages.createDiagnosticCollection(title);
  const output = window.createOutputChannel(title);
  let active: { doc: Document; controller: AbortController } | undefined;

  function cancel() {
    active?.controller.abort();
    active = undefined;
  }

  function release(doc: Document, notify = true) {
    reviews.get(doc)?.watcher.dispose();
    if (reviews.delete(doc) && notify) void refresh();
  }

  function forget(doc: Document, notify = true) {
    if (active?.doc === doc) cancel();
    diagnostics.delete(doc.uri);
    release(doc, notify);
  }

  function current(doc: Document) {
    if (workspace.isTrusted && !doc.isClosed && doc.languageId === plusId) return reviews.get(doc)?.catalog;
  }

  async function execute(task: 'inspect' | 'check' | 'run' | 'clear') {
    const editor = window.activeTextEditor;
    if (!workspace.isTrusted || !editor || editor.document.languageId !== plusId) return;
    const doc = editor.document;
    cancel();
    if (task === 'clear') return forget(doc);
    const { version } = doc;
    const controller = new AbortController();
    const { signal } = controller;
    active = { doc, controller };
    const settings = () => {
      const config = workspace.getConfiguration('siasunSpf', doc.uri);
      return {
        python: config.get('pythonPath', ''),
        profiles: config.get<Record<string, object>>('profiles', {}),
        scratch: config.get<number[]>('scratchRegisters', []),
      };
    };
    const config = settings();
    const snapshot = JSON.stringify(config);
    const valid = () => !signal.aborted && workspace.isTrusted && window.activeTextEditor === editor &&
      !doc.isClosed && doc.languageId === plusId && doc.version === version && JSON.stringify(settings()) === snapshot;
    let watcher: VSCode.FileSystemWatcher | undefined;
    async function query(payload: LibraryRequest) {
      const response = await window.withProgress({
        title: title + ' · ' + payload.dialect.toUpperCase(), location: vscode.ProgressLocation.Notification, cancellable: true,
      }, async (_, token) => {
        if (!valid() || token.isCancellationRequested) return;
        const listener = token.onCancellationRequested(() => controller.abort());
        try {
          return await tool(config.python, payload, signal);
        } finally {
          listener.dispose();
        }
      });
      return valid() ? response : undefined;
    }

    function reportError(report: LibraryReport) {
      if (!report.error) return;
      const range = sourceRange(vscode, doc, report.line, report.column);
      if (range) {
        const issue = new vscode.Diagnostic(range, report.error, vscode.DiagnosticSeverity.Error);
        issue.source = title;
        diagnostics.set(doc.uri, [issue]);
      }
      throw new Error(report.error);
    }

    try {
      const previous = reviews.get(doc);
      if (task === 'check' && !previous) throw new Error('Inspect SPF+ Libraries first for this document.');
      const dialect = task === 'check' ? previous!.dialect : await window.showQuickPick(['rc4', 'rc5'], {
        title: 'Select the offline SPF+ target',
      });
      if ((dialect !== 'rc4' && dialect !== 'rc5') || !valid()) return;
      const request = {
        dialect: dialect as Dialect, source: doc.getText(), profile: config.profiles[dialect], scratch: config.scratch,
      };
      diagnostics.delete(doc.uri);
      if (task === 'check') {
        const report = await query({ ...request, mode: 'check-libraries', libraries: previous!.catalog });
        if (!report) return;
        reportError(report);
        void window.showInformationMessage('SPF+ library calls match the inspected ' + dialect.toUpperCase() + ' signatures.');
        return;
      }

      const [uri] = await window.showOpenDialog({
        title: 'Review a trusted SPF+ SDK manifest', filters: { 'SPF+ libraries': ['toml'] },
        canSelectMany: false, canSelectFiles: true, canSelectFolders: false,
      }) ?? [];
      if (!uri || !valid()) return;
      if (uri.scheme !== 'file') throw new Error('Select a local TOML manifest.');
      const manifest = uri.fsPath;
      const link = await window.showQuickPick(['static', 'dynamic'], { title: 'Choose library linkage' });
      if ((link !== 'static' && link !== 'dynamic') || !valid()) return;
      const description = dialect.toUpperCase() + ' · ' + link + ' · ' + manifest;
      const consent = await window.showWarningMessage('Inspect this SDK with Clang?', {
        modal: true,
        detail: description + '\n\nThis reads the manifest, headers and selected files using local tools. ' +
          'Only inspect trusted SDKs. No library functions run during inspection.',
      }, 'Inspect Headers');
      if (consent !== 'Inspect Headers' || !valid()) return;

      // Begin watching before inspection. Never install a late catalog after
      // the SDK or document changed while the compiler was still working.
      release(doc);
      watcher = workspace.createFileSystemWatcher(new vscode.RelativePattern(path.dirname(manifest), '**/*'));
      const watching = watcher;
      let files = [manifest];
      const changed = (file: VSCode.Uri) => {
        if (watching !== watcher && reviews.get(doc)?.watcher !== watching) return;
        if (affectsSdk(file.fsPath, files) ||
          /\.(?:h|hh|hpp|hxx|inc|inl|toml|dll|so(?:\.\d+)*|dylib|lib|a)$/i.test(file.fsPath)) forget(doc);
      };
      watcher.onDidCreate(changed);
      watcher.onDidChange(changed);
      watcher.onDidDelete(changed);
      const inspection = await query({ ...request, mode: 'inspect-libraries', manifest, link });
      if (!inspection || !valid()) return;
      const catalog = libraryCatalog(inspection.libraries);
      if (catalog) {
        files = [...new Set([manifest, ...(inspection.files ?? [])])];
        reviews.set(doc, { catalog, dialect, watcher, files, manifest, link });
        watcher = undefined; // The review owns this watcher until invalidation.
        void refresh();
        output.appendLine(description + '\n' + describe(catalog) + '\n');
        output.show(true);
      }
      reportError(inspection);
      if (!catalog) throw new Error('No valid SDK signatures returned.');
      if (task !== 'run') return;
      const allow = inspection.imports;
      if (!allow?.length || allow.some(key => !Object.hasOwn(catalog, key)) || !inspection.fingerprint) {
        throw new Error('Run requires verified imports and matching SDK files.');
      }
      const approval = await window.showWarningMessage('Run these SPF+ libraries once?', {
        modal: true,
        detail: description + '\nSource · ' + doc.fileName + '\nLibraries · ' + allow.join(', ') +
          '\nSDK files\n' + files.join('\n') + '\n\nNative code runs with your account privileges. ' +
          'It can change files, launch processes and access the network. Only run code you trust.',
      }, 'Run Once');
      if (approval !== 'Run Once' || !valid()) return;
      const result = await query({ ...request, mode: 'run-libraries', manifest, link, allow,
        fingerprint: inspection.fingerprint });
      if (!result) return;
      if (result.error && result.fingerprint !== inspection.fingerprint) release(doc);
      reportError(result);
      output.appendLine(trace(result) + '\n');
      output.show(true);
    } catch (error) {
      if (valid()) void window.showErrorMessage(title + ' · ' + (error instanceof Error ? error.message : 'Request failed.'));
    } finally {
      watcher?.dispose();
      if (active?.controller === controller) active = undefined;
    }
  }

  function clear() {
    cancel();
    for (const review of reviews.values()) review.watcher.dispose();
    reviews.clear();
  }

  context.subscriptions.push(
    diagnostics, output, { dispose: clear },
    ...(['inspect', 'check', 'run', 'clear'] as const).map(task =>
      commands.registerCommand('siasunSpf.' + task + 'Libraries', () => execute(task))),
    window.onDidChangeActiveTextEditor(cancel),
    workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      if (!contentChanges.length) return;
      if (active?.doc === document) cancel();
      diagnostics.delete(document.uri);
      if (document.uri.scheme === 'file') {
        for (const [doc, review] of reviews) {
          if (doc !== document && affectsSdk(document.uri.fsPath, review.files)) forget(doc);
        }
      }
    }),
    workspace.onDidCloseTextDocument(doc => forget(doc, false)),
    workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('siasunSpf')) {
        clear();
        diagnostics.clear();
        void refresh();
      }
    }),
  );
  function reviewed(dialect: Dialect) {
    return [...reviews].filter(([doc, review]) => review.dialect === dialect && current(doc))
      .map(([doc, { manifest, link }]) => ({ doc, manifest, link }));
  }
  return { current, reviewed };
}
