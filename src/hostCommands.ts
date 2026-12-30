import type * as VSCode from 'vscode';
import { HostReport, HostRequest, runHostTool } from './editorTools';
import { plusId } from './plus';

const title = 'SIASUN SPF+ Hosts';
const languages = new Map([['python', 'Python'], ['rust', 'Rust'], ['c', 'C'], ['cpp', 'C++']]);
type Call = HostReport['calls'][number];
type Trace = NonNullable<HostReport['trace']>;

function callText(call: Call) {
  return 'Line ' + call.line + ' · ' + (call.job || 'main') + ' · ' + call.destination + ' = ' +
    call.name + '(' + call.arguments.join(', ') + ')';
}

function traceText(item: Trace[number]) {
  return callText(item) + ' → ' + item.result + ' · ' + languages.get(item.language);
}

function callCount(trace: Trace) {
  return trace.length === 1 ? '1 HOST call' : trace.length + ' HOST calls';
}

function summary(report: HostReport) {
  const lines = [
    'HOST functions · ' + report.functions.length,
    ...report.functions.map(fn => '  ' + languages.get(fn.language) + ' ' + fn.name + '(' +
      fn.parameters.map(p => p + ': INT').join(', ') + ') → INT · body line ' + fn.line),
    'Call sites · ' + report.calls.length,
    ...report.calls.map(call => '  ' + callText(call)),
    'Scratch registers used · ' + (report.scratch_used.join(', ') || 'none'),
  ];
  if (report.trace) {
    const registers = Object.entries(report.registers ?? {}).map(([key, value]) => key + ' = ' + value);
    lines.push('Trace · ' + callCount(report.trace),
      ...report.trace.map((item, i) => '  #' + (i + 1) + ' · ' + traceText(item)),
      'Registers · ' + (registers.join(', ') || 'none'),
      'Offline VM · ' + report.steps + ' steps · ' + report.event_count + ' virtual robot events');
  }
  return lines.join('\n');
}

// The compiler reports one-based UTF-8 byte columns. VS Code uses UTF-16.
export function sourceRange(vscode: typeof VSCode, doc: VSCode.TextDocument, line?: number, column?: number) {
  if (!line || !Number.isInteger(line) || line < 1 || line > doc.lineCount) return;
  const row = doc.lineAt(line - 1);
  if (!column || column <= 1) return row.range;
  let bytes = 0;
  let character = 0;
  for (const char of row.text) {
    bytes += Buffer.byteLength(char);
    if (bytes >= column) break;
    character += char.length;
  }
  return new vscode.Range(line - 1, character, line - 1, row.text.length);
}

export function registerHostCommands(vscode: typeof VSCode, context: VSCode.ExtensionContext, tool = runHostTool) {
  const { workspace, window, commands } = vscode;
  const diagnostics = vscode.languages.createDiagnosticCollection(title);
  const output = window.createOutputChannel(title);
  let active: { doc: VSCode.TextDocument; controller: AbortController } | undefined;

  function cancel() {
    active?.controller.abort();
    active = undefined;
  }

  function invalidate(doc: VSCode.TextDocument) {
    if (active?.doc === doc) cancel();
    diagnostics.delete(doc.uri);
  }

  async function showTrace(doc: VSCode.TextDocument, trace: Trace, valid: () => boolean) {
    const action = 'Show Trace';
    const choice = await window.showInformationMessage('Offline run completed with ' + callCount(trace) + '.', action);
    if (choice !== action || !valid()) return;
    const selected = await window.showQuickPick(trace.map((item, i) => ({
      label: '#' + (i + 1) + ' · ' + traceText(item), line: item.line,
    })), { title: 'Jump to a HOST call in the SPF+ source' });
    if (!selected || !valid()) return;
    const selection = sourceRange(vscode, doc, selected.line);
    if (selection) await window.showTextDocument(doc, { selection, preview: false });
  }

  async function execute(run: boolean) {
    const editor = window.activeTextEditor;
    if (!workspace.isTrusted || !editor || editor.document.languageId !== plusId) return;
    cancel();
    const doc = editor.document;
    const version = doc.version;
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

    const dialect = await window.showQuickPick(['rc4', 'rc5'], { title: 'Select the offline SPF+ target' });
    if ((dialect !== 'rc4' && dialect !== 'rc5') || !valid()) return;
    const target = dialect.toUpperCase();
    const name = doc.fileName;
    const request: HostRequest = {
      mode: 'inspect-hosts', dialect, source: doc.getText(), profile: config.profiles[dialect], scratch: config.scratch,
    };
    diagnostics.delete(doc.uri);

    async function query(payload: HostRequest) {
      const verb = payload.mode === 'inspect-hosts' ? 'Inspecting' : 'Running';
      const result = await window.withProgress({
        title: verb + ' SPF+ hosts for ' + target, location: vscode.ProgressLocation.Notification, cancellable: true,
      }, async (_, token) => {
        if (!valid() || token.isCancellationRequested) return;
        const listener = token.onCancellationRequested(() => controller.abort());
        try {
          return await tool(config.python, payload, signal);
        } finally {
          listener.dispose();
        }
      });
      if (!result || !valid()) return;
      if ('error' in result) {
        const range = sourceRange(vscode, doc, result.line, result.column);
        if (range) {
          const issue = new vscode.Diagnostic(range, result.error, vscode.DiagnosticSeverity.Error);
          issue.source = title + ' (' + target + ')';
          diagnostics.set(doc.uri, [issue]);
        }
        throw new Error(result.error);
      }
      return result;
    }

    try {
      // Inspect the exact source and target being approved. Only the second
      // request can run guests, with a fresh language allowlist for this run.
      let report = await query(request);
      if (!report || !valid()) return;
      const allow = [...new Set(report.functions.map(fn => fn.language))];
      if (allow.some(tag => !languages.has(tag))) throw new Error('Unknown HOST language.');
      if (run) {
        if (!allow.length) throw new Error('Declare a HOST function before running.');
        const action = 'Run Once';
        const names = allow.map(tag => languages.get(tag)).join(', ');
        const answer = await window.showWarningMessage('Run ' + names + ' host code for ' + target + '?', {
          modal: true,
          detail: 'The offline VM simulates the robot. Guest programs and compilers run unsandboxed with your ' +
            'account privileges. They can read or change files, launch processes and access the network. ' +
            'Only run code you trust.\n\nSource · ' + name + '\nFunctions · ' +
            report.functions.map(fn => fn.name).join(', '),
        }, action);
        if (answer !== action || !valid()) return;
        report = await query({ ...request, mode: 'run-hosts', allow });
        if (!report || !valid()) return;
        if (!report.trace) throw new Error('Missing HOST execution trace.');
      }
      output.appendLine(name + ' · ' + target + (run ? ' · Offline run' : ' · Inspection') + '\n' + summary(report) + '\n');
      output.show(true);
      if (report.trace?.length) void showTrace(doc, report.trace, valid).catch(error => {
        if (valid()) void window.showErrorMessage(String(error));
      });
    } catch (error) {
      if (valid()) void window.showErrorMessage(title + ' (' + target + ') · ' +
        (error instanceof Error ? error.message : 'Request failed.'));
    }
  }

  context.subscriptions.push(
    output, diagnostics, { dispose: cancel },
    commands.registerCommand('siasunSpf.inspectHosts', () => execute(false)),
    commands.registerCommand('siasunSpf.runHosts', () => execute(true)),
    window.onDidChangeActiveTextEditor(cancel),
    workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      if (contentChanges.length) invalidate(document);
    }),
    workspace.onDidCloseTextDocument(invalidate),
    workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('siasunSpf')) {
        cancel();
        diagnostics.clear();
      }
    }),
  );
}
