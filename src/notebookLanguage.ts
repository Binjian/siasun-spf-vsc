import {
  CompletionItem, CompletionItemKind, Hover, MarkupKind, Position, Range, TextEdit,
} from 'vscode-languageserver/node';
import type { Analysis, createAnalyzer, Issue } from './analysis';
import type { Dialect } from './catalog';
import type { LibraryCatalog } from './editorTools';
import { maxLength } from './sections';

export const notebookId = 'spf';

// Keep these descriptions available offline, even with no kernel installed.
// The kernel owns execution, permissions, argument validation and live state.
const commands: Record<string, string> = {
  '%help': 'List notebook commands.',
  '%registers': 'Inspect initialized registers and digital ports.',
  '%reset': 'Reset this notebook session.',
  '%input': 'Set a simulated digital input to 0 or 1.',
  '%trace': 'Inspect the latest execution trace.',
  '%hosts': 'List permitted HOST languages.',
  '%libraries': 'Inspect library signatures and permissions with %libraries [NAME] [--link static|dynamic].',
  '%robot': 'Inspect the symbolic robot.',
  '%ir': 'Show compiler instructions for the last program.',
  '%llvm': 'Generate LLVM IR for a supported integer program.',
  '%verify': 'Compare an integer run with the optional Lean checker.',
  '%assert': 'Check a register condition.',
  '%backend': 'Select vm, sim, native or jit for subsequent runs.',
  '%snapshot': 'Save the session state under a name.',
  '%restore': 'Restore a named snapshot.',
  '%%job': 'Define a named job from a native fragment.',
  '%%program': 'Run a complete native program in isolation.',
  '%%check': 'Check a complete native program or job without running it.',
  '%%compile': 'Preview SPF+ without execution. Use --hosted for HOST blocks and --libraries for imports.',
  '%%plus': 'Run SPF+ with optional --scratch indices. Check %hosts and %libraries before running trusted code.',
  '%%generate': 'Preview a native fragment from the prompt below.',
  '%%generate_plus': 'Draft SPF+ from a prompt. Use --libraries NAME to share selected signatures.',
  '%repair': 'Preview a correction for the last failed cell.',
  '%show_constraints': 'Show grammar and register constraints.',
  '%decode_step': 'Explore allowed characters after a JSON string prefix.',
  '%generate_tests': 'Replay the last cell offline and check for counterexamples.',
  '%explain_trace': 'Explain register changes and instruction visits.',
};

const flags: Record<string, string> = {
  '--hosted': 'Enable inline HOST calls. Execution requires kernel permission.',
  '--libraries': 'Enable imports from the configured library manifest.',
  '--link': 'Select static or dynamic linkage for this cell.',
  '--scratch': 'Reserve temporary integer registers, for example --scratch 80,81.',
};

export function plusOptionError(options: readonly string[]): string | undefined {
  const seen = new Set<string>();
  for (let i = 0; i < options.length; i++) {
    const flag = options[i];
    if (!Object.hasOwn(flags, flag)) return 'Unknown SPF+ option ' + flag + '.';
    if (seen.has(flag)) return 'Duplicate option ' + flag + '.';
    seen.add(flag);
    if (flag === '--link' && (!options.includes('--libraries') || !['static', 'dynamic'].includes(options[++i]))) {
      return 'Expected --libraries --link static|dynamic.';
    }
    if (flag === '--scratch' && !/^\d{1,5}(?:,\d{1,5})*$/.test(options[++i] ?? '')) {
      return 'Expected --scratch 80,81.';
    }
  }
}

export function notebookJob(header: string, dialect: Dialect) {
  const name = /^[ \t]*%%job[ \t]+(\S+)\s*$/.exec(header)?.[1];
  if (name && (dialect === 'rc4' ? /^[a-zA-Z_]\w*$/ : /^[a-zA-Z_]\w*\.spf$/).test(name)) return name;
}

type Mode = 'fragment' | 'program' | 'plus' | 'command';

export class NotebookCell {
  readonly mode: Mode;
  private readonly header: string;
  private readonly command?: string;
  private readonly bodyStart: number;

  constructor(private readonly text: string) {
    this.header = /^[^\r\n]*/.exec(text)![0];
    this.command = /^[ \t]*(%\S*)/.exec(this.header)?.[1];
    const newline = /^\r\n?|\n/.exec(text.slice(this.header.length));
    this.bodyStart = this.command ? this.header.length + (newline?.[0].length ?? 0) : 0;
    switch (this.command) {
      case '%%plus': case '%%compile': this.mode = 'plus'; break;
      case '%%program': case '%%check': this.mode = 'program'; break;
      case '%%job': case undefined: this.mode = 'fragment'; break;
      default: this.mode = 'command';
    }
  }

  inCommand(position: Position) {
    return this.mode === 'command' || (!!this.command && position.line === 0);
  }

  hover(position: Position): Hover | null {
    if (position.line !== 0) return null;
    for (const { index, 0: token } of this.header.matchAll(/\S+/g)) {
      if (index > position.character || index + token.length < position.character) continue;
      const value = commands[token] ?? (this.mode === 'plus' || this.command === '%libraries' ? flags[token] : undefined);
      if (typeof value === 'string') return { contents: { kind: MarkupKind.PlainText, value },
        range: Range.create(0, index, 0, index + token.length) };
    }
    return null;
  }

  completions(position: Position, libraries?: LibraryCatalog): CompletionItem[] {
    if (position.line !== 0) return [];
    const prefix = this.header.slice(0, position.character);
    const word = /\S*$/.exec(prefix)![0];
    const start = position.character - word.length;
    const end = position.character + /^\S*/.exec(this.header.slice(position.character))![0].length;
    const previous: string[] = this.header.slice(0, start).match(/\S+/g) ?? [];
    let candidates: string[] = [];
    if (!previous.length) candidates = Object.keys(commands);
    else if (this.command === '%backend' && previous.length === 1) candidates = ['vm', 'sim', 'native', 'jit'];
    else if (this.mode === 'plus' || this.command === '%libraries') {
      if (previous.at(-1) === '--link') candidates = ['static', 'dynamic'];
      else if (this.command === '%libraries') {
        if (previous.length === 1) candidates = Object.keys(libraries ?? {});
        if (!previous.includes('--link')) candidates.push('--link');
      } else if (previous.at(-1) !== '--scratch') {
        candidates = Object.keys(flags).filter(flag => !previous.includes(flag) &&
          (flag !== '--link' || previous.includes('--libraries')));
      }
    }
    // Include the % or -- in the edit. VS Code's default word range omits both.
    return candidates.filter(label => label.toLowerCase().startsWith(word.toLowerCase())).map(label => ({
      label, kind: CompletionItemKind.Keyword,
      detail: label.startsWith('%') ? commands[label] : label.startsWith('--') ? flags[label] : 'SPF notebook',
      textEdit: TextEdit.replace(Range.create(0, start, 0, end), label),
    }));
  }

  private checkHeader(dialect: Dialect): Issue | undefined {
    const error = (message: string): Issue => ({
      start: this.header.search(/\S/), end: this.header.length, kind: 'syntax', message,
    });
    const command = this.command;
    if (!command) return;
    if (!Object.keys(commands).some(key => key.startsWith(command))) {
      return error('Unknown SPF notebook command. See %help.');
    }
    if (this.command === '%%job' && !notebookJob(this.header, dialect)) {
      return error('Expected %%job ' + (dialect === 'rc4' ? 'name' : 'name.spf') + '.');
    }
    const options = this.header.trim().split(/\s+/).slice(1);
    if (this.mode === 'program' && options.length) return error(this.command + ' takes no arguments.');
    const issue = this.mode === 'plus' && plusOptionError(options);
    if (issue) return error(issue);
  }

  analyze(analyzer: Awaited<ReturnType<typeof createAnalyzer>>, dialect: Dialect, profiles: ReadonlySet<string>,
    libraries?: LibraryCatalog): Analysis {
    const empty: Analysis = { issues: [], ignored: [], labels: [] };
    if (this.text.length > maxLength) {
      empty.issues.push({ start: 0, end: 1, kind: 'limit', message: 'Cell exceeds the analysis size limit.' });
      return empty;
    }
    const headerIssue = this.checkHeader(dialect);
    if (headerIssue) empty.issues.push(headerIssue);
    // Commands and generation prompts contain no SPF source.
    if (this.mode === 'command') return empty;
    let start = this.bodyStart;
    let body = this.text.slice(start);
    const first = body.search(/\S/);
    if (first < 0) return empty;
    if (this.mode === 'plus') {
      // Mask the header in UTF-16 so guest ranges and library value offsets
      // remain cell-relative, including positions inside an unfinished block.
      const analysis = analyzer.analyzePlus(' '.repeat(this.header.length) + this.text.slice(this.header.length),
        profiles, libraries);
      if (headerIssue) analysis.issues.unshift(headerIssue);
      return analysis;
    }
    const fragment = this.mode === 'fragment';
    if (fragment) {
      const comment = dialect === 'rc4' ? /^(?:\/\/|;)/ : /^(?:\/\/ |! )/;
      if (!this.command && body.split(/\r?\n/).every(line => !line.trim() || comment.test(line.trimStart()))) {
        return empty;
      }
      // Mirror the kernel's _body wrapper. Reject nested commands or envelopes
      // before the job parser can consume them as section markers.
      const marker = /^[ \t]*(?:[%#]|(?:NOP|END)\b)/m.exec(body);
      if (marker) {
        empty.issues.push({ start: start + marker.index, end: start + marker.index + marker[0].length,
          kind: 'syntax', message: 'Expected a fragment. Use %%program for a complete program.' });
        return empty;
      }
      const skip = body.lastIndexOf('\n', first - 1) + 1;
      start += skip;
      body = body.slice(skip).trimEnd();
    }
    const prefix = fragment ? 'NOP\n' : '';
    const analysis = analyzer.analyze(prefix + body + (fragment ? '\nEND' : ''), dialect, this.command === '%%program');
    if (fragment) for (const issue of analysis.issues) {
      if (issue.kind === 'syntax' && (issue.start < prefix.length || issue.start > prefix.length + body.length)) {
        issue.message = 'Incomplete ' + dialect.toUpperCase() + ' fragment. Check the operands and block terminators.';
      }
    }
    // Translate once, before any feature consumes the index. A recovery node
    // can include the synthetic NOP or END, which have no edit range in a cell.
    const offset = (index: number) => start + Math.min(body.length, Math.max(0, index - prefix.length));
    for (const spans of [analysis.issues, analysis.jobIssues, analysis.labels, analysis.sites, analysis.ignored]) {
      for (const span of spans ?? []) {
        span.start = offset(span.start);
        span.end = offset(span.end);
      }
    }
    if (headerIssue) analysis.issues.unshift(headerIssue);
    return analysis;
  }
}
