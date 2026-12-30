import * as vscode from 'vscode';
import type { Dialect } from './catalog';
import { Kernel, KernelOutput, listKernels, savedDialect } from './notebookKernel';
import { notebookJob } from './notebookLanguage';
import { Access, verifyAccess } from './notebookAccess';

type Book = vscode.NotebookDocument;
type Cell = vscode.NotebookCell;
type RecordedCell = { cell: Cell; version: number };
const { commands, workspace, window } = vscode;
const notebookType = 'jupyter-notebook';

export function notebookPython(book?: Book) {
  return workspace.getConfiguration('siasunSpf', book?.uri).get('pythonPath', '');
}

export function notebookFor(doc: vscode.TextDocument) {
  if (doc.uri.scheme !== 'vscode-notebook-cell') return;
  return workspace.notebookDocuments.find(b => b.notebookType === notebookType &&
    b.getCells().some(c => c.document === doc));
}

function output(item: KernelOutput) {
  const Item = vscode.NotebookCellOutputItem;
  if ('data' in item) {
    const data = item.data;
    const items = [];
    for (const mime of ['text/html', 'text/plain']) {
      if (typeof data[mime] === 'string') items.push(Item.text(data[mime], mime));
    }
    if (data['application/json'] !== undefined) items.push(Item.json(data['application/json'], 'application/json'));
    return new vscode.NotebookCellOutput(items);
  }
  if ('text' in item) {
    return new vscode.NotebookCellOutput([item.name === 'stderr' ? Item.stderr(item.text) : Item.stdout(item.text)]);
  }
  return new vscode.NotebookCellOutput([Item.error({
    name: item.ename, message: item.evalue, stack: item.traceback.join('\n'),
  })]);
}

function requireTrust() {
  if (!workspace.isTrusted) throw new Error('SPF notebook execution requires a trusted workspace.');
}

export class Session {
  kernel?: Kernel;
  readonly disposables: vscode.Disposable[] = [];
  draft?: RecordedCell & { source: string };
  readonly jobs = new Map<string, RecordedCell>();
  last?: RecordedCell & { jobs: Map<string, RecordedCell> };
  private queue = Promise.resolve();
  private generation = 0;
  private closed = false;

  constructor(readonly book: Book, readonly dialect: Dialect, readonly controller: vscode.NotebookController,
    readonly access: Access | undefined, private readonly invalidate: () => void) {}

  private async rememberDialect() {
    const { metadata } = this.book;
    if (metadata.metadata?.kernelspec?.name === 'siasun-spf-' + this.dialect) return;
    const edit = new vscode.WorkspaceEdit();
    edit.set(this.book.uri, [vscode.NotebookEdit.updateNotebookMetadata({
      ...metadata, metadata: {
        ...metadata.metadata,
        kernelspec: { name: 'siasun-spf-' + this.dialect, language: 'spf', display_name: 'SIASUN SPF ' + this.dialect.toUpperCase() },
        language_info: { name: 'spf', version: this.dialect, file_extension: '.spf' },
      },
    })]);
    await workspace.applyEdit(edit);
  }

  run(cells: readonly Cell[]) {
    const generation = this.generation;
    const valid = () => !this.closed && !this.book.isClosed && this.generation === generation;
    const batch = cells.filter(c => c.kind === vscode.NotebookCellKind.Code)
      .map(cell => ({ cell, version: cell.document.version }));
    const execute = async () => {
      for (const { cell, version } of batch) {
        if (!valid() || cell.index < 0) break;
        requireTrust();
        const doc = cell.document;
        if (doc.languageId !== 'spf') throw new Error('Set the code cell language to SIASUN SPF Notebook.');
        const execution = this.controller.createNotebookCellExecution(cell);
        execution.start(Date.now());
        const cancel = execution.token.onCancellationRequested(() => this.interrupt());
        let success = false;
        try {
          if (!this.kernel) {
            await this.rememberDialect();
            if (!valid()) break;
            this.kernel = new Kernel(notebookPython(this.book));
            await this.kernel.request('start', { dialect: this.dialect, ...this.access?.permissions });
          }
          if (this.access) await verifyAccess(this.access);
          if (!valid()) break;
          requireTrust();
          if (doc.isClosed || doc.version !== version) throw new Error('SPF cell changed. Run it again.');
          const code = doc.getText();
          const reply = await this.kernel.request('execute', { code, cellId: doc.uri.fragment });
          if (!valid()) break;
          if (reply.status === 'ok') {
            const job = notebookJob(code.split(/\r?\n/, 1)[0], this.dialect);
            if (job) this.jobs.set(job, { cell, version });
            if (/^\s*%(reset|restore)\b/.test(code)) {
              this.jobs.clear();
              this.last = undefined;
            }
            for (const item of reply.outputs) {
              if (!('data' in item)) continue;
              const result = item.data['application/json'] as { kind?: string; isolated?: boolean; source?: string } | undefined;
              if (result?.kind === 'guidance' && result.source) this.draft = { cell, version, source: result.source };
              if (result?.kind === 'execution' && !result.isolated) {
                this.last = { cell, version, jobs: new Map(this.jobs) };
              }
            }
          }
          execution.executionOrder = reply.count;
          await execution.replaceOutput(reply.outputs.map(output));
          success = reply.status === 'ok';
          if (!success) break;
        } catch (error) {
          if (valid()) {
            await execution.replaceOutput([output({
              ename: 'SPF', evalue: error instanceof Error ? error.message : 'Kernel unavailable.', traceback: [],
            })]);
            if (valid()) this.invalidate();
          }
          break;
        } finally {
          cancel.dispose();
          execution.end(success, Date.now());
        }
      }
    };
    const running = this.queue.then(execute);
    this.queue = running.catch(() => {});
    return running;
  }

  async interrupt() {
    this.generation++;
    if (this.kernel?.busy) await this.kernel.request('interrupt').catch(() => this.invalidate());
  }

  private async disposeKernel() {
    this.last = undefined;
    this.jobs.clear();
    const kernel = this.kernel;
    this.kernel = undefined;
    await kernel?.dispose();
  }

  async dispose() {
    this.closed = true;
    for (const disposable of this.disposables) disposable.dispose();
    await this.disposeKernel();
  }
}

export function registerNotebooks(context: vscode.ExtensionContext, refresh: () => void) {
  const sessions = new Map<Book, Session>();
  const closing = new Set<Promise<void>>();
  const controllers: vscode.NotebookController[] = [];

  function select(book: Book, controller?: vscode.NotebookController, target?: Dialect, access?: Access) {
    const old = sessions.get(book);
    if (old && old.controller === controller && target === old.dialect) return old;
    sessions.delete(book);
    if (old) {
      const done = old.dispose();
      closing.add(done);
      void done.finally(() => closing.delete(done));
    }
    const session: Session | undefined = controller && target && new Session(book, target, controller, access, () => {
      if (sessions.get(book) === session) reset(book);
    });
    if (session) sessions.set(book, session);
    if (session || old) refresh();
    return session;
  }

  function reset(book: Book, access?: Access) {
    const old = sessions.get(book);
    if (!old) throw new Error('Select a local SIASUN SPF notebook kernel first.');
    select(book);
    return select(book, old.controller, old.dialect, access)!;
  }

  function active() {
    requireTrust();
    const book = window.activeNotebookEditor?.notebook;
    const session = book && sessions.get(book);
    if (!session) throw new Error('Select a local SIASUN SPF notebook kernel first.');
    return session;
  }

  for (const target of ['rc4', 'rc5'] as const) {
    const controller = vscode.notebooks.createNotebookController(
      'siasunSpf.' + target, notebookType, 'SIASUN SPF ' + target.toUpperCase() + ' (local)');
    controller.supportedLanguages = ['spf'];
    controller.supportsExecutionOrder = true;
    controller.description = 'SPF Assistant · local Python environment';
    controllers.push(controller);
    controller.executeHandler = async (cells, book) => {
      try {
        requireTrust();
        await select(book, controller, target)!.run(cells);
      } catch (error) {
        void window.showErrorMessage(String(error));
      }
    };
    controller.interruptHandler = book => sessions.get(book)?.interrupt();
    context.subscriptions.push(controller, controller.onDidChangeSelectedNotebooks(({ notebook, selected }) => {
      if (selected) select(notebook, controller, target);
      else if (sessions.get(notebook)?.controller === controller) select(notebook);
    }));
  }

  function affinity(book: Book) {
    if (book.notebookType !== notebookType) return;
    const target = savedDialect(book.metadata);
    for (const controller of controllers) {
      controller.updateNotebookAffinity(book, controller.id === 'siasunSpf.' + target
        ? vscode.NotebookControllerAffinity.Preferred : vscode.NotebookControllerAffinity.Default);
    }
  }

  async function discover(install: boolean) {
    requireTrust();
    const python = notebookPython();
    if (install && await window.showWarningMessage('Register RC4 and RC5 Jupyter kernels?', {
      modal: true, detail: 'Write both kernel specifications under the Python environment for ' +
        (python || 'the default Python') + '. Existing conflicting specifications are preserved.',
    }, 'Register Kernels') !== 'Register Kernels') return;
    requireTrust();
    const kernels = await listKernels(python, install);
    void window.showInformationMessage(kernels.map(k => k.name +
      (k.registered ? ' registered' : ' available locally without matching registration')).join(' · '));
    return kernels;
  }

  async function dispose() {
    for (const book of sessions.keys()) select(book);
    await Promise.all(closing);
  }

  workspace.notebookDocuments.forEach(affinity);
  context.subscriptions.push(
    { dispose }, workspace.onDidOpenNotebookDocument(affinity),
    workspace.onDidChangeNotebookDocument(e => {
      if (e.metadata) { affinity(e.notebook); refresh(); }
    }),
    workspace.onDidCloseNotebookDocument(book => select(book)),
    workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('siasunSpf.pythonPath')) for (const book of [...sessions.keys()]) reset(book);
    }),
    commands.registerCommand('siasunSpf.discoverKernels', () => discover(false)),
    commands.registerCommand('siasunSpf.installKernels', () => discover(true)),
    commands.registerCommand('siasunSpf.restartNotebook', () => {
      reset(active().book);
      void window.showInformationMessage('SPF session cleared. The next cell starts a fresh kernel.');
    }),
  );

  function dialect(book: Book) { return sessions.get(book)?.dialect ?? savedDialect(book.metadata); }
  return { sessions, active, reset, dialect, dispose };
}

export type Notebooks = ReturnType<typeof registerNotebooks>;
