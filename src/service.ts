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

type Analyzer = Awaited<ReturnType<typeof createAnalyzer>>;

// A service follows the live TextDocument. Replacing it on a dialect change
// invalidates the cached analysis even when the document version is unchanged.
export class SpfDocument {
  private cache?: { version: number; analysis: Analysis };

  constructor(
    private readonly doc: TextDocument,
    private readonly dialect: Dialect,
    private readonly analyzer: Analyzer,
  ) {}

  private get analysis(): Analysis {
    const { version } = this.doc;
    if (this.cache?.version !== version) {
      this.cache = { version, analysis: this.analyzer.analyze(this.doc.getText(), this.dialect) };
    }
    return this.cache.analysis;
  }

  private range(span: Span): Range {
    return Range.create(this.doc.positionAt(span.start), this.doc.positionAt(span.end));
  }

  private ignored(offset: number) {
    return this.analysis.ignored.some(span => offset >= span.start && offset < span.end);
  }

  diagnostics(): Diagnostic[] {
    const source = 'SIASUN ' + this.dialect.toUpperCase();
    return this.analysis.issues.slice(0, 100).map(issue => Diagnostic.create(
      this.range(issue), issue.message,
      issue.kind === 'syntax' ? DiagnosticSeverity.Error : DiagnosticSeverity.Warning,
      issue.kind, source,
    ));
  }

  needsJobs(position: Position) {
    const prefix = this.doc.getText(Range.create(position.line, 0, position.line, position.character));
    return /(?:^|:)\s*CALL\s+[\w.]*$/i.test(prefix) && !this.ignored(this.doc.offsetAt(position) - 1);
  }

  signatureHelp(position: Position) {
    return signatureHelp(this.doc.getText(), this.doc.offsetAt(position), this.dialect, this.analysis);
  }

  completions(position: Position, snippets: boolean, jobs: readonly string[] = []): CompletionItem[] {
    const prefix = this.doc.getText(Range.create(Position.create(position.line, 0), position));
    const offset = this.doc.offsetAt(position);
    if (!/^\s*\w*$/.test(prefix)) {
      const text = this.doc.getText();
      let analysis = this.analysis;
      // An unfinished quote can swallow later definitions in a multiline
      // string. Recover labels on a temporary copy, keeping real edit ranges.
      if (this.dialect === 'rc5' && /\bGOTO\s+"[^"]*$/i.test(prefix) &&
          !/^[^\r\n"]*"/.test(text.slice(offset))) {
        analysis = this.analyzer.analyze(text.slice(0, offset) + '"' + text.slice(offset), this.dialect);
      }
      return operandCompletions(text, offset, this.dialect, analysis, jobs, snippets);
    }
    if (this.ignored(offset)) return [];
    return catalog(this.dialect).flatMap(entry => entry.snippet ? [{
      label: entry.label,
      kind: CompletionItemKind.Snippet,
      detail: this.dialect.toUpperCase() + ' · ' + entry.description,
      insertText: snippets ? entry.snippet : snippetExample(entry.snippet),
      insertTextFormat: snippets ? InsertTextFormat.Snippet : InsertTextFormat.PlainText,
    }] : []);
  }

  hover(position: Position): Hover | null {
    const offset = this.doc.offsetAt(position);
    if (this.ignored(offset)) return null;
    const line = this.doc.getText(Range.create(position.line, 0, position.line + 1, 0));
    for (const match of line.matchAll(/[A-Za-z_][\w#]*/g)) {
      const start = match.index!;
      const end = start + match[0].length;
      if (position.character < start || position.character > end) continue;
      const key = match[0].replace(/#?\d+$/, '').toUpperCase();
      const entry = catalog(this.dialect).find(item => item.label === key);
      if (!entry) break;
      let value = '**' + entry.label + '** · ' + this.dialect.toUpperCase() + '\n\n' + entry.description;
      if (entry.snippet) value += '\n\n```siasun-spf\n' + snippetExample(entry.snippet) + '\n```';
      return {
        contents: { kind: MarkupKind.Markdown, value },
        range: Range.create(position.line, start, position.line, end),
      };
    }
    return null;
  }

  definitions(position: Position): Location[] {
    const offset = this.doc.offsetAt(position);
    const { labels } = this.analysis;
    const target = labels.find(label => label.start <= offset && offset < label.end);
    if (!target) return [];
    return labels.filter(label => label.definition && label.name === target.name)
      .map(label => Location.create(this.doc.uri, this.range(label)));
  }

  references(position: Position, includeDeclaration: boolean) {
    return references(this.doc, this.analysis, position, includeDeclaration);
  }

  prepareRename(position: Position) {
    return prepareRename(this.doc, this.analysis, position, this.dialect);
  }

  rename(position: Position, newName: string, versioned: boolean) {
    return renameLabel(this.doc, this.analysis, position, this.dialect, newName, this.analyzer, versioned);
  }

  symbols(): DocumentSymbol[] {
    return this.analysis.labels.filter(label => label.definition).map(label => {
      const range = this.range(label);
      return DocumentSymbol.create(this.doc.getText(range), 'Label', SymbolKind.Key, range, range);
    });
  }

  format(options: FormattingOptions, range?: Range): TextEdit[] {
    const span = range && { start: this.doc.offsetAt(range.start), end: this.doc.offsetAt(range.end) };
    return this.analyzer.format(this.doc.getText(), this.dialect, options, span)
      .map(edit => TextEdit.replace(this.range(edit), edit.newText));
  }
}
