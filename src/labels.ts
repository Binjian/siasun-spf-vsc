import { Location, LSPErrorCodes, Position, Range, ResponseError, TextDocumentEdit, TextEdit, WorkspaceEdit } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { Analysis, createAnalyzer, Label, maxLength, Span } from './analysis';
import type { Dialect } from './catalog';

function range(doc: TextDocument, { start, end }: Span): Range {
  return Range.create(doc.positionAt(start), doc.positionAt(end));
}

function labelAt(doc: TextDocument, analysis: Analysis, position: Position) {
  const offset = doc.offsetAt(position);
  const label = analysis.labels.find(l => l.start <= offset && offset < l.end);
  // RC4 allows a comment between LABEL and its operand. RC5 quoted labels
  // are themselves ignored spans for completion, but are valid targets here.
  if (label && !analysis.ignored.some(s => s.start > label.start && s.start <= offset && offset < s.end)) return label;
}

export function references(doc: TextDocument, analysis: Analysis, position: Position, includeDeclaration: boolean): Location[] {
  const target = labelAt(doc, analysis, position);
  if (!target) return [];
  return analysis.labels.filter(l => l.name === target.name && (includeDeclaration || !l.definition))
    .map(l => Location.create(doc.uri, range(doc, l)));
}

function reject(message: string): never {
  throw new ResponseError(LSPErrorCodes.RequestFailed, message);
}

function renameTarget(doc: TextDocument, analysis: Analysis, position: Position) {
  const target = labelAt(doc, analysis, position);
  if (!target) return;
  if (analysis.issues.some(issue => issue.kind !== 'label')) reject('Fix syntax errors before renaming a label.');
  const definitions = analysis.labels.filter(l => l.name === target.name && l.definition);
  if (!definitions.length) reject('This jump has no matching label in the current program.');
  if (definitions.length > 1) reject('Resolve duplicate label definitions before renaming.');
  return target;
}

function operand(text: string, label: Label, dialect: Dialect): Span {
  if (dialect === 'rc5') return { start: label.start + 1, end: label.end - 1 };
  // The analyzer normalizes L010, L 10 and LABEL 10 to the same key.
  let start = label.end - label.name.length;
  if (/^\d+$/.test(label.name)) while (start > label.start && text[start - 1] === '0') start--;
  return { start, end: label.end };
}

export function prepareRename(doc: TextDocument, analysis: Analysis, position: Position, dialect: Dialect) {
  const target = renameTarget(doc, analysis, position);
  if (!target) return null;
  const selection = range(doc, operand(doc.getText(), target, dialect));
  return { range: selection, placeholder: doc.getText(selection) };
}

export function renameLabel(
  doc: TextDocument, analysis: Analysis, position: Position, dialect: Dialect, newName: string,
  analyzer: Awaited<ReturnType<typeof createAnalyzer>>, versioned = false,
): WorkspaceEdit | null {
  const target = renameTarget(doc, analysis, position);
  if (!target) return null;
  const { labels } = analysis;
  let key = newName;
  if (dialect === 'rc5') {
    if (!newName.trim() || /["\x00-\x1f\x7f]/.test(newName)) reject('Enter a nonempty RC5 label without quotes or line breaks.');
  } else {
    // Accept either 20 or L20 for a numeric label. LABEL L20 is a distinct
    // named label in RC4, so do not guess if both spellings could apply.
    if (/^\d+$/.test(target.name) && /^L\d+$/.test(newName)) {
      if (labels.some(l => l.name === newName)) reject('Ambiguous RC4 label. Enter only the numeric part.');
      newName = newName.slice(1);
    }
    key = newName.replace(/^0+(?=\d)/, '');
    if (!/^(?:[1-9]\d{0,2}|[A-Za-z_]\w*)$/.test(key)) reject('Enter an RC4 identifier or a label number from 1 to 999.');
  }
  if (key === target.name) return null;
  if (labels.some(l => l.name === key)) reject('Another label or jump already uses this name.');

  const text = doc.getText();
  let length = text.length;
  const edits: TextEdit[] = [];
  for (const label of labels) {
    if (label.name !== target.name) continue;
    const slot = operand(text, label, dialect);
    // A compact numeric target needs a separator when changed to a name.
    const separate = dialect === 'rc4' && text[slot.start - 1] === 'L' && !/^\d/.test(newName);
    const replacement = separate ? ' ' + newName : newName;
    length += replacement.length - (slot.end - slot.start);
    if (length > maxLength) reject('Renaming would exceed the SPF analysis size limit.');
    edits.push(TextEdit.replace(range(doc, slot), replacement));
  }

  // Reparse before returning edits. Every definition and jump must retain
  // its role and normalized target, including labels outside the rename.
  const checked = analyzer.analyze(TextDocument.applyEdits(doc, edits), dialect);
  if (checked.issues.some(issue => issue.kind !== 'label') || checked.labels.length !== labels.length ||
      checked.labels.some((l, i) => l.definition !== labels[i].definition ||
        l.name !== (labels[i].name === target.name ? key : labels[i].name))) {
    reject('Cannot rename this label without changing the program syntax or jump targets.');
  }
  if (versioned) return { documentChanges: [TextDocumentEdit.create({ uri: doc.uri, version: doc.version }, edits)] };
  return { changes: { [doc.uri]: edits } };
}
