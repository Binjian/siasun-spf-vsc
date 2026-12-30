import type * as VSCode from 'vscode';
import type { Analysis } from './analysis';
import type { Dialect } from './catalog';
import { instructions, maxLength } from './sections';

// Recognize complete headers while their missing bodies make the program
// temporarily unparseable. A one-line branch never opens a block.
const integer = /(?:0|[1-9]\d*)/.source;
const index = '\\[(?:' + integer + '|I\\[' + integer + '\\])\\]';
const intVar = '[IHB]' + index;
const number = /-?(?:0|[1-9]\d*|\d+\.\d+)/.source;
const bound = '(?:' + intVar + '|' + number + ')';
const scalar = '(?:' + bound + '|R' + index + '|PR?' + index + /\.(?:[xyzXYZ]|rz|RZ|[jJ][1-4])/.source + ')';
const comparison = new RegExp('^(?:' + scalar + '|(?:D[IO]|G[IO][BHIF])' + index + ') (?:==|!=|[<>]=?) ' + scalar + '$');
const loop = new RegExp('^' + intVar + ' *= *' + bound + ' ' + intVar + ' [<>]=? ' + bound + ' STEP -?' + integer + '$');
const whileValue = new RegExp('^(?:' + integer + '|' + intVar + ')$');
const switchValue = new RegExp('^[IHBRS]' + index + '$');

function header(line: string, dialect: Dialect) {
  const code = line.trim().replace(/[ \t]+/g, ' ');
  if (dialect === 'rc4') {
    return /^IF THEN (?:[IRB]|PR?|Str|S[IR#]|(?:LS|IN|OT|OUT|AIN|AOUT|[IO]G(?:H|FA)?)#)\d+(?:\.\d+)? *(?:==?|<>|[<>]=?) *(?:-?\d+(?:\.\d+)?|[A-Za-z_]\w*|[A-Za-z]+#\d+|"[^"]*")$/.test(code)
      ? 'IF' : undefined;
  }
  const match = /^(IF|WHILE|FOR|SWITCH) (.+)$/.exec(code);
  if (!match) return;
  const [, keyword, args] = match;
  const value = args.replace(/ ?\[ ?/g, '[').replace(/ ?\]/g, ']').replace(/- (?=\d)/g, '-');
  if (keyword === 'FOR') return loop.test(value) ? keyword : undefined;
  if (keyword === 'SWITCH') return switchValue.test(value) ? keyword : undefined;
  if (keyword === 'IF') return comparison.test(value) ? keyword : undefined;
  if (whileValue.test(value)) return keyword;
  if (value.split(value.includes(' AND ') ? ' AND ' : ' OR ').every(part => comparison.test(part))) return keyword;
}

function needsCloser(text: string, start: number, indent: string, keyword: string, dialect: Dialect) {
  const analysis: Analysis = { labels: [], issues: [], ignored: [] };
  const section = instructions(text, analysis);
  if (start < section.start || start >= section.end) return false;
  let ignored = 0, parents = 0, nested = 0, first = true;
  for (const match of text.matchAll(/^([ \t]*)([A-Z]\w*)[^\r\n]*/gm)) {
    const [line, prefix, word] = match;
    const offset = match.index + prefix.length;
    if (offset < section.start) continue;
    if (offset >= section.end) break;
    while (analysis.ignored[ignored]?.end <= offset) ignored++;
    if (analysis.ignored[ignored]?.start <= offset) {
      if (match.index === start) return false;
      continue;
    }
    if (word === 'END') return match.index > start;
    if (match.index === start) continue;
    const opens = word === keyword && header(line, dialect) === keyword;
    const closes = word === 'END' + keyword;
    if (match.index < start) {
      if (opens) parents++;
      if (closes && parents) parents--;
      continue;
    }
    // Do not split an existing body. A less-indented closer can belong to
    // an enclosing block, but only if that block actually exists.
    if (first && prefix.length > indent.length) return false;
    first = false;
    if (opens) nested++;
    if (nested && closes) nested--;
    else if (!nested && (closes || (keyword === 'IF' && /^ELSE(?:IF)?$/.test(word)) ||
        (keyword === 'SWITCH' && /^(CASE|DEFAULT)$/.test(word)))) {
      if (prefix.length >= indent.length || !parents) return false;
      if (closes) parents--;
    }
  }
  return true;
}

// The offset is the start of the just-inserted newline, in UTF-16 units.
export function blockCompletion(text: string, offset: number, dialect: Dialect, unit: string) {
  if (text.length > maxLength) return;
  const start = text.lastIndexOf('\n', offset - 1) + 1;
  const line = text.slice(start, offset);
  const keyword = header(line, dialect);
  if (!keyword || !/^\r?\n[ \t]*(?:\r?\n|$)/.test(text.slice(offset))) return;
  const indent = /^[ \t]*/.exec(line)![0];
  if (!needsCloser(text, start, indent, keyword, dialect)) return;
  const inner = indent + unit;
  const eol = text[offset] === '\r' ? '\r\n' : '\n';
  const body = keyword === 'SWITCH' ? [inner + 'DEFAULT', inner + unit, inner + unit + 'BREAK'] : [inner];
  const row = keyword === 'SWITCH' ? 1 : 0;
  return { text: [...body, indent + 'END' + keyword].join(eol), row, column: body[row].length };
}

export function registerBlockCompletion(
  vscode: typeof VSCode, context: VSCode.ExtensionContext, dialectFor: (doc: VSCode.TextDocument) => Dialect,
) {
  const { workspace, window } = vscode;
  context.subscriptions.push(workspace.onDidChangeTextDocument(async ({ document: doc, contentChanges, reason }) => {
    if (reason !== undefined || doc.isClosed || doc.languageId !== 'siasun-spf' || contentChanges.length !== 1) return;
    const [change] = contentChanges;
    if (change.rangeLength || !/^\r?\n[ \t]*$/.test(change.text)) return;
    const editor = window.activeTextEditor;
    if (editor?.document !== doc || editor.selections.length !== 1 || !editor.selection.isEmpty) return;
    const line = change.range.start.line;
    // Selection updates can arrive before or after the document change.
    const cursor = editor.selection.active;
    if (cursor.line === line ? cursor.character !== change.range.start.character : cursor.line !== line + 1) return;
    if (!/^[ \t]*(IF|WHILE|FOR|SWITCH)\b/.test(doc.lineAt(line).text) ||
        !workspace.getConfiguration('siasunSpf', doc.uri).get('autoCloseBlocks', true)) return;
    const { insertSpaces, indentSize, tabSize } = editor.options;
    const width = typeof indentSize === 'number' ? indentSize : typeof tabSize === 'number' ? tabSize : 4;
    const plan = blockCompletion(doc.getText(), change.rangeOffset, dialectFor(doc), insertSpaces === false ? '\t' : ' '.repeat(width));
    if (!plan) return;

    const version = doc.version;
    const body = doc.lineAt(line + 1);
    try {
      const applied = await editor.edit(edit => edit.replace(body.range, plan.text),
        { undoStopBefore: false, undoStopAfter: true });
      if (applied && editor === window.activeTextEditor && !doc.isClosed && doc.version === version + 1) {
        const row = line + 1 + plan.row;
        editor.selection = new vscode.Selection(row, plan.column, row, plan.column);
      }
    } catch {
      // The editor may have closed or become read-only during Enter.
    }
  }));
}
