import * as path from 'node:path';
import { Language, Parser, Query } from 'web-tree-sitter';
import { Dialect } from './catalog';
import { Edit, editedSection, formatInstructions, FormatOptions } from './formatter';
import { inferDialect } from './inference';
import { rewriteInstructions } from './rewrite';
import { instructions, maxLength } from './sections';
import { indexJob, indexNative, Site } from './symbols';
import { HostBlock, indexPlus } from './plus';
import type { LibraryCatalog } from './editorTools';
import type { LibraryValues } from './libraryLanguage';

export { maxLength };

// web-tree-sitter (string input) and VS Code both use UTF-16 offsets.
export interface Span { start: number; end: number }
export interface Issue extends Span {
  kind: 'syntax' | 'label' | 'limit' | 'job' | 'symbol';
  message: string;
}
export interface Label extends Span { name: string; definition: boolean }
export type RewritePlan = { edits: Edit[]; warnings: string[] } | (Span & { error: string });
export interface Analysis {
  issues: Issue[];
  labels: Label[];
  ignored: Span[];
  sites?: Site[];
  hosts?: HostBlock[];
  libraryValues?: LibraryValues;
  libraryAliases?: Map<string, string>;
  jobIssues?: Issue[];
  indirect?: Set<string>;
}

function syntaxHint(line: string, dialect: Dialect, missing?: string): string {
  if (!line.trim() && dialect === 'rc5') return 'Remove this blank line within the RC5 instruction section.';
  if (missing) return 'Expected ' + (missing === 'NEWLINE' ? 'a line break' : missing) + '.';
  if (/^\s*MOV[JLCS]\b/.test(line)) {
    return dialect === 'rc5'
      ? 'Check the RC5 position (P[…] or PR[…]), V, ACC and FINE or CNT operands.'
      : 'Check the RC4 target and motion parameters. Use compact points such as P1 or PR1.';
  }
  if (/^\s*NOP\b/.test(line) && dialect === 'rc5') return 'Check that the program ends with END and all blocks are closed.';
  if (/^\s*(IF|WHILE|FOR|SWITCH)\b/.test(line)) return 'Check the condition and matching block terminator.';
  return 'Invalid ' + dialect.toUpperCase() + ' syntax. Check the instruction, operands and dialect.';
}

function checkLabels(result: Analysis) {
  const defined = new Set<string>();
  for (const label of result.labels) {
    if (!label.definition) continue;
    if (defined.has(label.name)) result.issues.push({ ...label, kind: 'label', message: 'Duplicate label in this program.' });
    defined.add(label.name);
  }
  for (const label of result.labels) {
    if (!label.definition && !defined.has(label.name)) {
      result.issues.push({ ...label, kind: 'label', message: 'No matching label in this program.' });
    }
  }
}

function rewriteError(text: string, span: Span, message: string, base = 0) {
  const start = base + span.start;
  const end = base + span.end;
  let line = 1, lineStart = 0;
  for (let i = 0; i < start; i++) {
    if (text[i] === '\n') {
      line++;
      lineStart = i + 1;
    }
  }
  // Only include the opcode or destination register, never a string literal
  // or the rest of a possibly very large source line.
  const opcode = /^[ \t]*([A-Za-z_]\w*(?:\[\d+\])?)/.exec(text.slice(lineStart, lineStart + 80))?.[1];
  const where = 'Line ' + line + (opcode ? ' (' + opcode + ')' : '');
  return { start, end, error: where + '. ' + message };
}

// Diagnostics and formatting must operate on exactly the same part of the job.
function body(text: string, result: Analysis): Span | undefined {
  if (text.length > maxLength) {
    result.issues.push({ start: 0, end: 1, kind: 'limit', message: 'Local analysis skipped above one million characters.' });
    return;
  }
  if (!text.trim()) return;
  const section = instructions(text, result);
  if (result.issues.length) return;
  // Scan once. Backtracking over long runs of internal blank lines can
  // otherwise block the extension host before parsing even starts.
  let { start, end } = section;
  while (end > start && (text[end - 1] === '\r' || text[end - 1] === '\n')) end--;
  if (!text.slice(start, end).trim()) {
    result.issues.push({ start, end: start, kind: 'syntax', message: 'The instruction section is empty.' });
    return;
  }
  return { start, end };
}

export async function createAnalyzer() {
  await Parser.init();
  const parser = new Parser();
  async function load(dialect: Dialect | 'job' | 'plus', labels = '') {
    const language = await Language.load(path.join(__dirname, '../parsers', dialect + '.wasm'));
    const query = new Query(language, '(ERROR) @error (MISSING) @missing ' + labels);
    return { language, query };
  }
  const grammars = {
    job: await load('job'),
    plus: await load('plus'),
    rc4: await load('rc4', '(label_definition) @definition (goto_target) @jump'),
    rc5: await load('rc5', '(labelExp (STRING) @definition) (gotoExp (STRING) @jump)'),
  };

  function parse(source: string, dialect: keyof typeof grammars) {
    parser.setLanguage(grammars[dialect].language);
    const deadline = Date.now() + 150;
    const tree = parser.parse(source, null, { progressCallback: () => Date.now() > deadline });
    if (!tree) parser.reset();
    return tree;
  }

  function analyzePlus(text: string, profileNames: ReadonlySet<string> = new Set(), catalog?: LibraryCatalog): Analysis {
    const result: Analysis = { issues: [], labels: [], ignored: [] };
    const tree = text.length <= maxLength && parse(text, 'plus');
    if (!tree) {
      result.issues.push({ start: 0, end: 1, kind: 'limit', message: 'SPF+ analysis exceeded the size or time limit.' });
      return result;
    }
    try {
      for (const { node } of grammars.plus.query.captures(tree.rootNode)) {
        result.issues.push({ start: node.startIndex, end: node.endIndex, kind: 'syntax',
          message: node.isMissing ? 'Expected ' + node.type + '.' : 'Invalid SPF+ statement or unmatched block.' });
        if (result.issues.length === 100) break;
      }
      indexPlus(tree.rootNode, result, profileNames, text, catalog);
      return result;
    } finally {
      tree.delete();
    }
  }

  function analyze(text: string, dialect: Dialect, requireProgram = false): Analysis {
    const result: Analysis = { issues: [], labels: [], ignored: [] };
    const section = body(text, result);
    if (!section) return result;
    const { start, end } = section;
    const { query } = grammars[dialect];
    const tree = parse(text.slice(start, end), dialect);
    if (!tree) {
      result.issues.push({ start: 0, end: 1, kind: 'limit', message: 'Local parsing timed out. Try a smaller program.' });
      return result;
    }
    try {
      let lastErrorEnd = -1;
      for (const { node, name } of query.captures(tree.rootNode)) {
        const span = { start: start + node.startIndex, end: start + node.endIndex };
        if (name === 'error' || name === 'missing') {
          // Skip nested recovery nodes that repeat a larger syntax error.
          if (span.start < lastErrorEnd) continue;
          if (result.issues.length === 100) break;
          lastErrorEnd = span.end;
          const from = text.lastIndexOf('\n', span.start - 1) + 1;
          const next = text.indexOf('\n', span.start);
          const line = text.slice(from, next < 0 ? end : next);
          result.issues.push({
            ...span, kind: 'syntax', message: syntaxHint(line, dialect, node.isMissing ? node.type : undefined),
          });
        } else {
          // RC4 L010, L 10 and LABEL 10 denote the same label.
          const field = node.childForFieldName(name === 'definition' ? 'label_name' : 'target');
          let key = dialect === 'rc5' ? node.text.slice(1, -1) : field?.text ?? node.text.slice(1);
          if (dialect === 'rc4' && /^\d+$/.test(key)) key = key.replace(/^0+(?=\d)/, '');
          result.labels.push({ ...span, name: key, definition: name === 'definition' });
        }
      }
      if (!tree.rootNode.hasError) {
        // The RC4 grammar accepts fragments. The kernel's isolated program
        // compiler requires both delimiters even in that dialect.
        if (requireProgram && dialect === 'rc4') {
          const statements = tree.rootNode.namedChildren.filter(node => node && !node.isExtra);
          if (statements[0]?.type !== 'program_header' || statements.at(-1)?.type !== 'program_footer') {
            result.issues.push({ start, end, kind: 'syntax', message: 'Expected a complete NOP … END program.' });
          }
        }
        checkLabels(result);
        indexNative(tree.rootNode, start, result);
      }
    } finally {
      tree.delete();
    }
    if (/^\s*#(?:JOB|INST)\b/.test(text)) {
      const envelope = parse(text, 'job');
      if (envelope) {
        try { indexJob(envelope.rootNode, result); } finally { envelope.delete(); }
      }
    }
    return result;
  }

  function format(text: string, dialect: Dialect, options: FormatOptions, range?: Span) {
    const section = body(text, { issues: [], labels: [], ignored: [] });
    if (!section) return [];
    return formatInstructions(text, section, dialect, options, range ?? section, source => parse(source, dialect), maxLength);
  }

  function planRewrite(text: string, from: Dialect, options: FormatOptions): RewritePlan {
    const result: Analysis = { issues: [], labels: [], ignored: [] };
    const section = body(text, result);
    if (!section) {
      const issue = result.issues[0] ?? { start: 0, end: 0, message: 'The instruction section is empty.' };
      return rewriteError(text, issue, issue.message);
    }
    const source = text.slice(section.start, section.end);
    const original = analyze(source, from);
    const issue = original.issues[0];
    if (issue) return rewriteError(text, issue, issue.message, section.start);
    const to = from === 'rc4' ? 'rc5' : 'rc4';
    const translation = rewriteInstructions(source, from, original.labels);
    if ('error' in translation) return rewriteError(text, translation, translation.error, section.start);
    const { candidate, warnings, origin } = translation;
    const available = maxLength - (text.length - source.length);
    const tooLarge = () => rewriteError(text, { start: section.start, end: section.start },
      'Conversion would exceed the one million character limit. Try a smaller program.');
    if (candidate.length > available) return tooLarge();
    const checked = analyze(candidate, to);
    const problem = checked.issues[0];
    if (problem) {
      return rewriteError(text, origin(problem.start),
        'The converted program failed ' + to.toUpperCase() + ' validation. ' + problem.message, section.start);
    }
    if (checked.labels.length !== original.labels.length) {
      return rewriteError(text, section, 'Conversion changed the number of labels or jumps. Check the label definitions.');
    }

    // Apply the verified target-dialect spacing in the same undo step.
    const newText = editedSection(candidate, { start: 0, end: candidate.length }, format(candidate, to, options));
    if (newText.length > available) return tooLarge();
    return { edits: newText === source ? [] : [{ ...section, newText }], warnings };
  }

  return {
    analyze,
    analyzePlus,
    format,
    planRewrite,
    rewrite(text: string, from: Dialect, options: FormatOptions): Edit[] | undefined {
      const plan = planRewrite(text, from, options);
      return 'edits' in plan ? plan.edits : undefined;
    },
    infer(text: string): Dialect | undefined {
      const result: Analysis = { issues: [], labels: [], ignored: [] };
      const section = body(text, result);
      if (section) return inferDialect(text, section, result.ignored, parse);
    },
    dispose() {
      for (const grammar of Object.values(grammars)) grammar.query.delete();
      parser.delete();
    },
  };
}
