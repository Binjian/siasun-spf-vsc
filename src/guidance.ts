import type * as VSCode from 'vscode';
import type { Dialect } from './catalog';
import { registerDiff } from './diff';
import { leanSummary, runEditorTool, runGuidanceTool } from './editorTools';
import { plusId } from './plus';
import { instructions, maxLength } from './sections';
import { endpoint } from './transport';

const nativeId = 'siasun-spf';
const generate = 'siasunSpf.generateBlock';
const repair = 'siasunSpf.repairBlock';
type Document = VSCode.TextDocument;
type Inspect = (doc: Document, dialect: Dialect, candidate?: string) =>
  Promise<{ labels: string[]; issue?: string } | null>;
interface Preview {
  doc: Document;
  valid: () => boolean;
  range: VSCode.Range;
  replacement: string;
}

function options(workspace: typeof VSCode.workspace, doc: Document, dialect: Dialect) {
  const settings = workspace.getConfiguration('siasunSpf', doc.uri);
  const provider = settings.get<string>('guidanceProvider', 'offline');
  if (!['offline', 'ollama', 'llamacpp'].includes(provider)) throw new Error('Unknown guidance provider.');
  const lean = settings.get<boolean>('guidanceLean', false);
  if (typeof lean !== 'boolean') throw new Error('Set siasunSpf.guidanceLean to true or false.');
  const url = process.env.SPF_GUIDANCE_URL;
  const model = process.env.SPF_GUIDANCE_MODEL;
  if (provider !== 'offline' && (!url || (provider === 'ollama' && !model))) {
    throw new Error('Set SPF_GUIDANCE_URL and, for Ollama, SPF_GUIDANCE_MODEL in the extension host environment.');
  }
  const inventory = settings.get<Record<string, Record<string, unknown>>>('guidanceInventory', {})[dialect] ?? {};
  const profile = settings.get<Record<string, Record<string, unknown>>>('profiles', {})[dialect] ?? {};
  if (profile.dialect && profile.dialect !== dialect) throw new Error('Controller profile dialect mismatch.');
  const { frames, ...controller } = profile; // Frame inventory is for the local checker only.
  return {
    python: settings.get('pythonPath', ''),
    destination: provider === 'offline' ? 'offline Python tools' : provider + ' at ' + endpoint(url!) +
      (provider === 'ollama' ? ' (' + model + ')' : ''),
    profile,
    constraints: {
      provider, dialect, profile: { ...controller, dialect }, job_names: profile.jobs ?? [],
      registers: inventory.registers, outputs: inventory.outputs, moves: inventory.moves,
      procedures: inventory.procedures,
      scratch: settings.get<number[]>('scratchRegisters', []),
      format: provider === 'llamacpp' ? 'source' : 'plan',
      ...(lean && { lean, attempts: provider === 'offline' ? 1 : 2 }),
    },
  };
}

// Replace complete lines only. A bare cursor inserts above the current
// instruction, while a standalone comment becomes an editable prompt.
export function blockTarget(doc: Document, selection: VSCode.Range, fixing: boolean) {
  const first = doc.lineAt(selection.start.line);
  const last = doc.lineAt(selection.end.line - (!selection.isEmpty && selection.end.character === 0 ? 1 : 0));
  const text = doc.getText();
  if (text.length > maxLength) throw new Error('Program exceeds the analysis size limit.');
  const comment = first.text.match(/^\s*(?:\/\/|;|!\s)\s*(.*)$/)?.[1];
  const insert = !fixing && selection.isEmpty && !!first.text.trim() && comment === undefined;
  const start = doc.offsetAt(first.range.start);
  const end = insert ? start : doc.offsetAt(last.range.end);
  const section = doc.languageId === plusId ? { start: 0, end: text.length }
    : instructions(text, { issues: [], ignored: [], labels: [] });
  if (start < section.start || end > section.end || (start === section.end && start < text.length)) {
    throw new Error('Select only instruction lines inside the job.');
  }
  const fragment = !!(text.slice(section.start, start).trim() || text.slice(end, section.end).trim());
  const source = text.slice(start, end);
  if (fixing && (!source.trim() || source.length > 100_000)) {
    throw new Error('Select 1–100,000 characters of code for repair.');
  }
  const where = insert ? 'before line ' + (first.lineNumber + 1)
    : 'on lines ' + (first.lineNumber + 1) + '–' + (last.lineNumber + 1);
  const indent = first.text.match(/^[ \t]*/)?.[0] ?? '';
  return { start, end, source, fragment, where, comment, indent, insert };
}

export function registerGuidance(
  vscode: typeof VSCode,
  context: VSCode.ExtensionContext,
  dialect: (doc: Document) => Dialect,
  inspect: Inspect,
  request = runGuidanceTool,
  check = runEditorTool,
) {
  const { window, workspace, commands } = vscode;
  const previews = registerDiff<Preview>(vscode, context, 'siasun-spf-guidance');
  const pending = new Set<AbortController>();
  const stale = 'The SPF source or settings changed. Generate a new preview.';

  async function draft(fixing: boolean, anchor?: { uri: string; version: number; line: number }) {
    const editor = window.activeTextEditor;
    if (!editor || !workspace.isTrusted) return;
    const doc = editor.document;
    const { version, languageId } = doc;
    const plus = languageId === plusId;
    if (!plus && languageId !== nativeId) return;
    if (anchor && (doc.uri.toString() !== anchor.uri || version !== anchor.version)) return;
    const selection = anchor && editor.selection.isEmpty ? doc.lineAt(anchor.line).range : editor.selection;
    const target = blockTarget(doc, selection, fixing);
    const selected = plus ? await window.showQuickPick(['rc4', 'rc5'], { title: 'Check SPF+ for controller' }) : dialect(doc);
    if (selected !== 'rc4' && selected !== 'rc5') return;
    const config = options(workspace, doc, selected);
    const { python, constraints, destination } = config;
    const valid = () => {
      if (!workspace.isTrusted || doc.isClosed || doc.version !== version || doc.languageId !== languageId ||
          (!plus && dialect(doc) !== selected)) return false;
      try { return JSON.stringify(options(workspace, doc, selected)) === JSON.stringify(config); }
      catch { return false; }
    };
    const title = (fixing ? 'Repair' : 'Generate') + ' ' + (plus ? 'SPF+ ' : '') + selected.toUpperCase() + ' block';
    const prompt = fixing ? undefined : await window.showInputBox({
      title, value: target.comment, placeHolder: 'Count 3 times by 2 in I[1]',
      validateInput: input => input.trim() && input.length <= 32_000 ? undefined : 'Enter 1–32,000 characters.',
    });
    if ((!fixing && !prompt?.trim()) || !valid()) return;
    const info = plus ? { labels: [] } : await inspect(doc, selected);
    if (!info || !valid()) throw new Error(stale);
    const payload = {
      ...constraints, labels: [...new Set(info.labels)], action: fixing ? 'repair' : 'generate',
      language: plus ? 'plus' : 'native', fragment: !plus && target.fragment,
      prompt, source: fixing ? target.source : undefined,
    };
    const confirm = 'Generate Preview';
    const detail = [
      'Python checks the entire edited document locally. No edit is applied until you accept the diff.',
      constraints.lean && 'Lean and the VM must agree on final integer registers for the proposed block alone, starting with no initial values.',
      constraints.attempts === 2 && [
        'Allow up to two model requests.',
        fixing && 'Lean checks runnable repair source before the first request. That request may include the findings.',
        'A retry may send the draft, diagnostics and trace to the same service.',
        'Lean findings may include a case index and up to eight VM and Lean register differences. Full reports stay local.',
      ].filter(Boolean).join(' '),
      constraints.provider === 'offline' ? 'No network request.' : 'The model service may retain submitted data.',
      (fixing ? 'Source for repair\n' : 'Prompt\n') + (prompt ?? target.source),
      'Profile and constraints\n' + JSON.stringify({ ...constraints, labels: payload.labels }),
    ].filter(Boolean).join('\n\n');
    const answer = await window.showWarningMessage(title + ' ' + target.where + ' using ' + destination + '?',
      { modal: true, detail }, confirm);
    if (answer !== confirm || !valid()) return;
    await window.withProgress({ title, cancellable: true, location: vscode.ProgressLocation.Notification },
      async (_, token) => {
        if (!valid() || token.isCancellationRequested) return;
        const controller = new AbortController();
        pending.add(controller);
        const cancel = token.onCancellationRequested(() => controller.abort());
        try {
          const result = await request(python, payload, controller.signal);
          if (controller.signal.aborted || !valid()) return;
          const evidence = constraints.lean ? leanSummary(result.lean) + ' · ' : '';
          if (!plus && Object.keys(result.jobs).length) {
            throw new Error('The proposal requires additional jobs. Generate in an SPF+ editor to keep all procedures.');
          }
          const eol = doc.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
          const replacement = result.source.trimEnd().split(/\r?\n/).map(line => target.indent + line).join(eol)
            + (target.insert ? eol : '');
          if (replacement === target.source) return void window.showInformationMessage(evidence + 'No SPF changes needed.');
          const before = doc.getText();
          const candidate = before.slice(0, target.start) + replacement + before.slice(target.end);
          if (candidate.length > maxLength) throw new Error('Proposed program exceeds the analysis size limit.');
          if (!plus) {
            if (/^[ \t]*#(?:JOB|PARAM|INST)\b/m.test(replacement)) throw new Error('A block cannot replace job metadata.');
            const checked = await inspect(doc, selected, candidate);
            if (!checked) throw new Error(stale);
            if (checked.issue) throw new Error('Cannot insert the proposed block. ' + checked.issue);
          }
          if (controller.signal.aborted || !valid()) return;
          const report = await check(python, { mode: plus ? 'compile' : 'check', profile: config.profile,
            dialect: selected, scratch: constraints.scratch, source: candidate });
          if (!valid() || controller.signal.aborted) return;
          if ('error' in report) throw new Error(report.error);
          if ('diagnostics' in report && report.diagnostics.length) {
            const blocking = report.diagnostics.find(item => item.severity === 'error');
            if (blocking) throw new Error(blocking.message);
            void window.showWarningMessage('Review ' + report.diagnostics.length + ' job or profile warnings. ' +
              report.diagnostics.slice(0, 3).map(item => item.message).join(' '));
          }
          const range = new vscode.Range(doc.positionAt(target.start), doc.positionAt(target.end));
          await previews.show(evidence + title + ' · ' + target.where, before, candidate, 'Original', 'Proposal',
            { doc, valid, range, replacement });
        } catch (error) {
          if (!controller.signal.aborted) throw error;
        } finally {
          pending.delete(controller);
          cancel.dispose();
        }
      });
  }

  async function apply() {
    const preview = previews.active();
    if (!preview) return;
    const { doc, valid, range, replacement } = preview.data;
    const editor = valid() && await window.showTextDocument(doc, { preview: false });
    if (!editor || !valid()) return void window.showWarningMessage(stale);
    if (!await editor.edit(edit => edit.replace(range, replacement))) throw new Error('Could not apply the proposal.');
    await window.tabGroups.close(preview.tab, true);
  }

  function report(error: unknown) {
    void window.showErrorMessage(error instanceof Error ? error.message : 'SPF guidance failed.');
  }
  context.subscriptions.push(
    { dispose: () => pending.forEach(controller => controller.abort()) },
    commands.registerCommand(generate, () => draft(false).catch(report)),
    commands.registerCommand(repair, anchor => draft(true, anchor).catch(report)),
    commands.registerCommand('siasunSpf.applyGuidance', () => apply().catch(report)),
    vscode.languages.registerCodeActionsProvider([nativeId, plusId], {
      provideCodeActions(doc, range, ctx) {
        if (!workspace.isTrusted) return [];
        const diagnostics = ctx.diagnostics.filter(d => d.source?.startsWith('SIASUN '));
        if (!diagnostics.length) return [];
        const title = 'Preview constrained SPF repair';
        const action = new vscode.CodeAction(title, vscode.CodeActionKind.QuickFix);
        action.diagnostics = diagnostics;
        action.command = { title, command: repair, arguments: [{
          uri: doc.uri.toString(), version: doc.version, line: range.start.line,
        }] };
        return [action];
      },
    }, { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }),
  );
}
