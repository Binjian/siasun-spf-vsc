import * as path from 'node:path';
import { Language, Parser, Query } from 'web-tree-sitter';
import { Dialect } from './catalog';
import { Edit, editedSection, formatInstructions, FormatOptions } from './formatter';
import { inferDialect } from './inference';
import { rewriteInstructions } from './rewrite';

// web-tree-sitter (string input) and VS Code both use UTF-16 offsets.
export interface Span { start: number; end: number }
export interface Issue extends Span {
  kind: 'syntax' | 'label' | 'limit';
  message: string;
}
export interface Label extends Span { name: string; definition: boolean }
export interface Analysis {
  issues: Issue[];
  labels: Label[];
  ignored: Span[];
}

// Mirror treesitter4robotcode.rc5_syntax_graph.instruction_source. Header
// metadata is free text, but a marker inside a quoted instruction is data.
function instructions(text: string, result: Analysis): Span {
  const tokens = /\/\/[^\n]*|;[^\n]*|! [^\n]*|"[^"]*(?:"|$)|^[ \t]*#(JOB|INST|PARAM)[ \t]*\r?(?:\n|$)/gm;
  let start = 0;
  let match;
  while ((match = tokens.exec(text))) {
    const section = match[1];
    if (!section) {
      result.ignored.push({ start: match.index, end: tokens.lastIndex });
    } else if (section === 'PARAM') {
      result.ignored.push({ start: match.index, end: text.length });
      return { start, end: match.index };
    } else if (start === 0) {
      if (section === 'JOB') {
        // Ignore unbalanced quotes in free-text metadata before #INST.
        const marker = /^[ \t]*#INST[ \t]*\r?(?:\n|$)/gm;
        marker.lastIndex = tokens.lastIndex;
        if (!marker.exec(text)) {
          result.issues.push({ kind: 'syntax', start: match.index, end: tokens.lastIndex, message: 'Job has no #INST section.' });
          return { start: 0, end: 0 };
        }
        tokens.lastIndex = marker.lastIndex;
      }
      start = tokens.lastIndex;
      result.ignored.push({ start: 0, end: start });
    }
  }
  return { start, end: text.length };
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

const maxLength = 1_000_000;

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
  async function load(dialect: Dialect, labels: string) {
    const language = await Language.load(path.join(__dirname, '../parsers', dialect + '.wasm'));
    const query = new Query(language, '(ERROR) @error (MISSING) @missing ' + labels);
    return { language, query };
  }
  const grammars = {
    rc4: await load('rc4', '(label_definition) @definition (goto_target) @jump'),
    rc5: await load('rc5', '(labelExp (STRING) @definition) (gotoExp (STRING) @jump)'),
  };

  function parse(source: string, dialect: Dialect) {
    parser.setLanguage(grammars[dialect].language);
    const deadline = Date.now() + 150;
    const tree = parser.parse(source, null, { progressCallback: () => Date.now() > deadline });
    if (!tree) parser.reset();
    return tree;
  }

  function analyze(text: string, dialect: Dialect): Analysis {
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
      if (!tree.rootNode.hasError) checkLabels(result);
      return result;
    } finally {
      tree.delete();
    }
  }

  function format(text: string, dialect: Dialect, options: FormatOptions, range?: Span) {
    const section = body(text, { issues: [], labels: [], ignored: [] });
    if (!section) return [];
    return formatInstructions(text, section, dialect, options, range ?? section, source => parse(source, dialect), maxLength);
  }

  function rewrite(text: string, from: Dialect, options: FormatOptions): Edit[] | undefined {
    const section = body(text, { issues: [], labels: [], ignored: [] });
    if (!section) return;
    const source = text.slice(section.start, section.end);
    const original = analyze(source, from);
    if (original.issues.length) return;
    const to = from === 'rc4' ? 'rc5' : 'rc4';
    const candidate = rewriteInstructions(source, from, original.labels);
    if (!candidate || text.length - source.length + candidate.length > maxLength) return;
    const checked = analyze(candidate, to);
    if (checked.issues.length || checked.labels.length !== original.labels.length) return;

    // Apply the verified target-dialect spacing in the same undo step.
    const newText = editedSection(candidate, { start: 0, end: candidate.length }, format(candidate, to, options));
    if (text.length - source.length + newText.length > maxLength) return;
    return newText === source ? [] : [{ ...section, newText }];
  }

  return {
    analyze,
    format,
    rewrite,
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
