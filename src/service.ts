import {
  CompletionItem, CompletionItemKind, Diagnostic, DiagnosticSeverity, DocumentSymbol,
  FormattingOptions, Hover, InsertTextFormat, Location, MarkupKind, Position, Range,
  SymbolKind, TextEdit,
} from 'vscode-languageserver/node';
import type { TextDocument } from 'vscode-languageserver-textdocument';
import type { Analysis, createAnalyzer, Span } from './analysis';
import { catalog, Dialect, snippetExample } from './catalog';
import { operandCompletions, signatureHelp } from './intellisense';
import { prepareRename, references, renameLabel } from './labels';
import { guestKeywords, plusCatalog, plusId } from './plus';
import { NotebookCell, notebookId, notebookJob } from './notebookLanguage';
import type { LibraryCatalog } from './editorTools';
import { libraryCompletions, librarySignature, plusPrefix } from './libraryLanguage';
import { canRenamePoint, pointSlot, related, renamePoint, siteAt } from './symbols';

type Analyzer = Awaited<ReturnType<typeof createAnalyzer>>;

// HOST calls may only supply the entire RHS of a plain assignment. Match an
// unfinished call too, while the parser is still recovering at the cursor.
function hostExpression(prefix: string) {
  const match = /^\s*(?:IF\s[^:;]+:\s*)?(I\[\d+\]|[a-zA-Z_]\w*)\s*=(?!=)\s*(.*)$/.exec(prefix);
  if (!match || /^(?:B|R|PR?)\d+$/.test(match[1])) return undefined;
  return match[2];
}

// A service follows the live TextDocument. Replacing it on a dialect change
// invalidates the cached analysis even when the document version is unchanged.
export class SpfDocument {
  private cache?: { version: number; analysis: Analysis; cell?: NotebookCell };

  constructor(
    private readonly doc: TextDocument,
    private readonly dialect: Dialect,
    private readonly analyzer: Analyzer,
    private readonly profileNames: ReadonlySet<string> = new Set(),
    private readonly libraries?: LibraryCatalog,
  ) {}

  get notebook() { return this.doc.languageId === notebookId; }
  private get plus() { return this.doc.languageId === plusId || this.cell?.mode === 'plus'; }
  private get cell() { return this.notebook ? this.state.cell : undefined; }
  private get analysis() { return this.state.analysis; }

  private get state() {
    const { version } = this.doc;
    if (this.cache?.version !== version) {
      const text = this.doc.getText();
      const cell = this.notebook ? new NotebookCell(text) : undefined;
      const analysis = cell ? cell.analyze(this.analyzer, this.dialect, this.profileNames, this.libraries)
        : this.doc.languageId === plusId ? this.analyzer.analyzePlus(text, this.profileNames, this.libraries)
          : this.analyzer.analyze(text, this.dialect);
      this.cache = { version, analysis, cell };
    }
    return this.cache;
  }

  notebookJob(header: string) { return notebookJob(header, this.dialect); }

  private range(span: Span): Range {
    return Range.create(this.doc.positionAt(span.start), this.doc.positionAt(span.end));
  }

  private ignored(offset: number) {
    return this.analysis.ignored.some(span => offset >= span.start && offset < span.end);
  }

  diagnostics(): Diagnostic[] {
    const source = this.plus ? 'SIASUN SPF+' : 'SIASUN ' + this.dialect.toUpperCase();
    const { issues, jobIssues } = this.analysis;
    return issues.concat(jobIssues ?? []).slice(0, 100).map(issue => Diagnostic.create(
      this.range(issue), issue.message,
      issue.kind === 'syntax' ? DiagnosticSeverity.Error : DiagnosticSeverity.Warning,
      issue.kind, source,
    ));
  }

  needsJobs(position: Position) {
    if (this.cell?.inCommand(position)) return false;
    const prefix = this.doc.getText(Range.create(position.line, 0, position.line, position.character));
    if (this.plus) {
      const context = plusPrefix(prefix);
      if (!context || context.quoted !== undefined) return false;
    }
    return /(?:^|:)\s*CALL\s+[\w.]*$/i.test(prefix) && !this.ignored(this.doc.offsetAt(position) - 1);
  }

  signatureHelp(position: Position) {
    if (this.cell?.inCommand(position)) return null;
    if (this.plus) {
      if (this.ignored(this.doc.offsetAt(position))) return null;
      const prefix = plusPrefix(this.doc.getText(Range.create(Position.create(position.line, 0), position)))?.code;
      if (!prefix) return null;
      const api = librarySignature(prefix, this.analysis, this.libraries);
      if (api) return api;
      const match = /^(\w+)\s*\((.*)$/.exec(hostExpression(prefix) ?? '');
      if (!match) return null;
      const host = this.analysis.hosts?.find(item => item.name === match[1]);
      if (!host) return null;
      let depth = 0;
      let activeParameter = 0;
      for (const char of match[2]) {
        if (char === '(') depth++;
        if (char === ')' && --depth < 0) return null;
        if (char === ',' && depth === 0) activeParameter++;
      }
      const parameters = host.parameters.map(param => ({ label: param.label }));
      return { signatures: [{ label: host.signature, parameters }], activeSignature: 0, activeParameter };
    }
    return signatureHelp(this.doc.getText(), this.doc.offsetAt(position), this.dialect, this.analysis);
  }

  completions(position: Position, snippets: boolean, jobs: readonly string[] = []): CompletionItem[] {
    const cell = this.cell;
    if (cell?.inCommand(position)) return cell.completions(position, this.libraries);
    const prefix = this.doc.getText(Range.create(Position.create(position.line, 0), position));
    const offset = this.doc.offsetAt(position);
    if (this.plus) {
      const guest = this.analysis.hosts?.find(item => item.start <= offset && offset < item.end);
      if (guest) {
        if (guest.language === 'PYTHON' ? prefix.includes('#') : prefix.includes('//')) return [];
        return [
          ...guest.parameters.map(param => ({
            label: param.name, kind: CompletionItemKind.Variable, detail: 'HOST parameter · INT',
          })),
          ...guestKeywords[guest.language].map(label => ({ label, kind: CompletionItemKind.Keyword })),
        ];
      }
      const context = plusPrefix(prefix);
      if (this.ignored(offset) || !context) return [];
      if (context.quoted !== undefined && !this.libraries) return [];
      const call = /\bCALL\s+[\w.]*$/.test(prefix);
      const skip = /^\s*HOST\s+[\w+]*$/.test(prefix) ? 'HOST ' : '';
      const entries: CompletionItem[] = skip || /^\s*\w*$/.test(prefix) ? plusCatalog
        .filter(entry => entry.label.startsWith(skip))
        .map(entry => ({
          label: entry.label.slice(skip.length), kind: CompletionItemKind.Snippet, detail: entry.description,
          insertText: (snippets ? entry.snippet! : snippetExample(entry.snippet!)).slice(skip.length),
          insertTextFormat: snippets ? InsertTextFormat.Snippet : InsertTextFormat.PlainText,
        })) : [];
      if (skip) return entries;
      if (this.libraries) {
        const suffix = this.doc.getText(Range.create(position, Position.create(position.line + 1, 0)));
        const library = libraryCompletions(context.code, suffix, offset, this.analysis, this.libraries, snippets,
          this.dialect, context.quoted);
        if (library && (context.code.includes('.') || /^\s*IMPORT\s+/.test(prefix))) return library;
        if (context.quoted !== undefined) return [];
        if (library) entries.push(...library);
      }
      const expression = hostExpression(prefix);
      if (expression !== undefined && /^\w*$/.test(expression)) {
        const suffix = this.doc.getText(Range.create(position, Position.create(position.line + 1, 0)));
        for (const host of this.analysis.hosts ?? []) {
          const args = host.parameters.map((_, i) => '${' + (i + 1) + ':0}').join(', ');
          const snippet = host.name + (/^\s*\(/.test(suffix) ? '' : '(' + args + ')');
          entries.push({ label: host.name, detail: host.signature, kind: CompletionItemKind.Function,
            insertText: snippets ? snippet : snippetExample(snippet),
            insertTextFormat: snippets ? InsertTextFormat.Snippet : InsertTextFormat.PlainText });
        }
      }
      for (const site of this.analysis.sites ?? []) {
        if (site.definition && !site.scope && !['label', 'host', 'library', 'local'].includes(site.kind)
          && (site.kind === 'procedure') === call) {
          entries.push({ label: site.name, detail: site.detail,
            kind: call ? CompletionItemKind.Function : CompletionItemKind.Variable });
        }
      }
      if (call) for (const job of jobs) entries.push({ label: job, kind: CompletionItemKind.File });
      if (!call) for (const name of this.profileNames) {
        if (!entries.some(item => item.label === name)) {
          entries.push({ label: name, kind: CompletionItemKind.Variable, detail: 'Controller profile alias' });
        }
      }
      return entries;
    }
    if (!/^\s*\w*$/.test(prefix)) {
      const text = this.doc.getText();
      let analysis = this.analysis;
      // An unfinished quote can swallow later definitions in a multiline
      // string. Recover labels on a temporary copy, keeping real edit ranges.
      if (this.dialect === 'rc5' && /\bGOTO\s+"[^"]*$/i.test(prefix) &&
          !/^[^\r\n"]*"/.test(text.slice(offset))) {
        const fixed = text.slice(0, offset) + '"' + text.slice(offset);
        analysis = cell ? new NotebookCell(fixed).analyze(this.analyzer, this.dialect, this.profileNames)
          : this.analyzer.analyze(fixed, this.dialect);
      }
      const items = operandCompletions(text, offset, this.dialect, analysis, jobs, snippets);
      if (cell) for (const item of items) {
        if (item.kind === CompletionItemKind.File) item.detail = 'Notebook job';
      }
      return items;
    }
    if (this.ignored(offset)) return [];
    const entries = catalog(this.dialect).filter(entry =>
      cell?.mode !== 'fragment' || !['NOP', 'PROGRAM', 'END'].includes(entry.label));
    const commands = cell && position.line === 0 && !prefix.trim() ? cell.completions(position) : [];
    return commands.concat(entries.flatMap(entry => entry.snippet ? [{
      label: entry.label,
      kind: CompletionItemKind.Snippet,
      detail: this.dialect.toUpperCase() + ' · ' + entry.description,
      insertText: snippets ? entry.snippet : snippetExample(entry.snippet),
      insertTextFormat: snippets ? InsertTextFormat.Snippet : InsertTextFormat.PlainText,
    }] : []));
  }

  hover(position: Position): Hover | null {
    if (this.cell?.inCommand(position)) return this.cell.hover(position);
    const offset = this.doc.offsetAt(position);
    const site = siteAt(this.analysis, offset);
    if (site) {
      const detail = related(this.analysis, site).find(s => s.definition)?.detail ?? site.detail;
      if (detail) return { contents: { kind: MarkupKind.PlainText, value: detail }, range: this.range(site) };
    }
    if (this.ignored(offset)) return null;
    const line = this.doc.getText(Range.create(position.line, 0, position.line + 1, 0));
    if (this.plus && plusPrefix(line.slice(0, position.character))?.quoted !== undefined) return null;
    for (const match of line.matchAll(/[A-Za-z_][\w#]*/g)) {
      const start = match.index!;
      const end = start + match[0].length;
      if (position.character < start || position.character > end) continue;
      let key = match[0].replace(/#?\d+$/, '').toUpperCase();
      if (this.plus && key === 'HOST') key += ' ' + line.trim().split(/\s+/)[1]?.replace('C++', 'CPP');
      const entry = (this.plus ? plusCatalog : catalog(this.dialect)).find(item => item.label === key);
      if (!entry) break;
      let value = '**' + entry.label + '** · ' + (this.plus ? 'SPF+' : this.dialect.toUpperCase()) + '\n\n' + entry.description;
      if (entry.snippet) value += '\n\n```siasun-spf\n' + snippetExample(entry.snippet) + '\n```';
      return {
        contents: { kind: MarkupKind.Markdown, value },
        range: Range.create(position.line, start, position.line, end),
      };
    }
    return null;
  }

  jobAt(position: Position) {
    const site = siteAt(this.analysis, this.doc.offsetAt(position));
    return site?.kind === 'job' ? site.name : undefined;
  }

  definitions(position: Position): Location[] {
    const offset = this.doc.offsetAt(position);
    const site = siteAt(this.analysis, offset);
    if (site) return related(this.analysis, site).filter(s => s.definition)
      .map(s => Location.create(this.doc.uri, this.range(s)));
    const { labels } = this.analysis;
    const target = labels.find(label => label.start <= offset && offset < label.end);
    if (!target) return [];
    return labels.filter(label => label.definition && label.name === target.name)
      .map(label => Location.create(this.doc.uri, this.range(label)));
  }

  references(position: Position, includeDeclaration: boolean) {
    const site = siteAt(this.analysis, this.doc.offsetAt(position));
    if (site) return related(this.analysis, site).filter(s => includeDeclaration || !s.definition)
      .map(s => Location.create(this.doc.uri, this.range(s)));
    return references(this.doc, this.analysis, position, includeDeclaration);
  }

  prepareRename(position: Position) {
    if (this.notebook) return null;
    const site = siteAt(this.analysis, this.doc.offsetAt(position));
    if (site?.kind === 'point') return canRenamePoint(this.analysis, site) ? pointSlot(this.doc, site) : null;
    return prepareRename(this.doc, this.analysis, position, this.dialect);
  }

  rename(position: Position, newName: string, versioned: boolean) {
    if (this.notebook) return null;
    const site = siteAt(this.analysis, this.doc.offsetAt(position));
    if (site?.kind === 'point') return renamePoint(this.doc, this.analysis, site, newName,
      text => this.analyzer.analyze(text, this.dialect), versioned);
    return renameLabel(this.doc, this.analysis, position, this.dialect, newName, this.analyzer, versioned);
  }

  symbols(): DocumentSymbol[] {
    const symbols = this.analysis.labels.filter(label => label.definition).map(label => {
      const range = this.range(label);
      return DocumentSymbol.create(this.doc.getText(range), 'Label', SymbolKind.Key, range, range);
    });
    for (const site of this.analysis.sites ?? []) {
      if (!site.definition) continue;
      const range = this.range(site);
      const kind = site.kind === 'procedure' || site.kind === 'host' ? SymbolKind.Function :
        site.kind === 'library' ? SymbolKind.Module :
        site.kind === 'constant' ? SymbolKind.Constant : SymbolKind.Variable;
      symbols.push(DocumentSymbol.create(this.doc.getText(range), site.kind, kind, range, range));
    }
    return symbols;
  }

  format(options: FormattingOptions, range?: Range): TextEdit[] {
    if (this.plus || this.notebook) return [];
    const span = range && { start: this.doc.offsetAt(range.start), end: this.doc.offsetAt(range.end) };
    return this.analyzer.format(this.doc.getText(), this.dialect, options, span)
      .map(edit => TextEdit.replace(this.range(edit), edit.newText));
  }
}
