import * as vscode from 'vscode';
import type { Dialect } from './catalog';
import { runEditorTool } from './editorTools';
import { plusId } from './plus';

export function registerChecks(
  context: vscode.ExtensionContext,
  dialect: (doc: vscode.TextDocument) => Dialect,
  openProgram: (dialect: Dialect, content: string) => Promise<void>,
) {
  const { window, workspace } = vscode;
  const diagnostics = vscode.languages.createDiagnosticCollection('SIASUN full job');
  async function run(compile: boolean) {
    const doc = window.activeTextEditor?.document;
    if (!workspace.isTrusted || !doc || doc.languageId !== (compile ? plusId : 'siasun-spf')) return;
    const version = doc.version;
    const target = compile ? await window.showQuickPick(['rc4', 'rc5'] as const, {
      title: 'Compile SPF+ for controller', placeHolder: 'Select the native output dialect',
    }) : dialect(doc);
    const valid = () => workspace.isTrusted && !doc.isClosed && doc.version === version &&
      (compile || dialect(doc) === target);
    if ((target !== 'rc4' && target !== 'rc5') || !valid()) return;
    const settings = workspace.getConfiguration('siasunSpf', doc.uri);
    const profile = settings.get<Record<string, object>>('profiles', {})[target];
    const scratch = settings.get<number[]>('scratchRegisters', []);
    try {
      const result = await runEditorTool(settings.get('pythonPath', ''), {
        mode: compile ? 'compile' : 'check', source: doc.getText(), dialect: target, profile, scratch,
      });
      if (!valid()) return;
      if ('error' in result) {
        void window.showErrorMessage('SIASUN ' + target.toUpperCase() + ' · ' + result.error);
        return;
      }
      if ('diagnostics' in result) {
        diagnostics.set(doc.uri, result.diagnostics.map(item => {
          const span = new vscode.Range(doc.positionAt(item.start), doc.positionAt(item.end));
          const severity = item.severity === 'error' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning;
          const d = new vscode.Diagnostic(span, item.message, severity);
          d.code = item.code;
          d.source = 'SIASUN job (' + target.toUpperCase() + ')';
          return d;
        }));
        if (!result.diagnostics.length) void window.showInformationMessage('No job or profile issues found.');
        return;
      }
      const names = Object.keys(result.jobs);
      const choice = names.length ? await window.showQuickPick([
        { label: 'Main program', body: result.main },
        ...names.map(name => ({ label: 'CALL ' + name, body: result.jobs[name] })),
      ], { title: 'Open generated ' + target.toUpperCase() + ' job', placeHolder: 'Choose a job to open in an untitled editor' })
        : { body: result.main };
      if (choice && valid()) await openProgram(target, choice.body);
    } catch (error) {
      if (valid()) void window.showErrorMessage(error instanceof Error ? error.message : 'SPF command failed.');
    }
  }
  context.subscriptions.push(diagnostics,
    vscode.commands.registerCommand('siasunSpf.compilePlus', () => run(true)),
    vscode.commands.registerCommand('siasunSpf.checkJob', () => run(false)),
    workspace.onDidChangeTextDocument(({ document }) => diagnostics.delete(document.uri)),
    workspace.onDidCloseTextDocument(doc => diagnostics.delete(doc.uri)),
    workspace.onDidChangeConfiguration(event => { if (event.affectsConfiguration('siasunSpf')) diagnostics.clear(); }),
  );
  return diagnostics;
}
