import type { Tree } from 'web-tree-sitter';
import type { Span } from './analysis';
import type { Dialect } from './catalog';

export interface FormatOptions { tabSize: number; insertSpaces: boolean }
interface Edit extends Span { newText: string }
interface Token extends Span {
  type: string;
  parent: string;
  column: number;
  level: number;
}

// Increase indentation when entering a block's body. In particular, an RC4
// WHILE ... L10 or RC5 IF ... : GOTO has no body, and BREAK can occur in loops.
function indent(parent: string, type: string): number {
  switch (parent) {
    case 'if_statement':
    case 'else_clause':
      return /^(IF|THEN|ELSE|ELSEIF|ELSE IF|ENDIF|else_clause|condition_expression|goto_target)$/.test(type) ? 0 : 1;
    case 'ifExp': return type === 'inst' ? 1 : 0;
    case 'whileExp':
    case 'forExp': return type === 'whileOpExp' ? 1 : 0;
    case 'switchExp':
      if (type === 'switchOpExp' || type === 'BREAK') return 2;
      return /^(caseExp|DEFAULT|COMMENT|NOTE)$/.test(type) ? 1 : 0;
    case 'caseExp': return type === 'switchOpExp' || type === 'BREAK' ? 1 : 0;
    default: return 0;
  }
}

// RC5 labels are siblings of the instructions they introduce. Track their
// block levels so a new label replaces its peer and leaving a block restores
// the enclosing label's indentation.
function rc5LineLevel(token: Token, labels: number[]): number {
  const isLabel = token.parent === 'labelExp';
  const maxLevel = isLabel || token.type === 'instEnd' ? token.level - 1 : token.level;
  while (labels.length && labels[labels.length - 1] > maxLevel) labels.pop();
  const level = token.level + labels.length;
  if (isLabel) labels.push(token.level);
  return level;
}

function spacing(left: Token, right: Token, gap: string, dialect: Dialect): string {
  if (right.type === 'comment' || right.type === 'studComment') return gap;
  if (dialect === 'rc4') {
    // Some legacy parameters are single tokens ending in '=' (e.g. VJ=).
    if (left.type.endsWith('=') || right.type === '=' ||
        left.parent === 'comparison_operator' || right.parent === 'comparison_operator') return '';
  } else {
    const operator = /^(assignOp|relationOp|arithOp|logicOp|shiftOp)$/;
    if (operator.test(left.parent) || operator.test(right.parent)) return ' ';
    if (left.type === '-' && left.parent === 'number') return '';
  }
  return gap ? ' ' : '';
}

// Record the ordered tree, including anonymous operators, field roles and
// exact leaf text. Only horizontal SPACE nodes are insignificant in RC5.
function inspect(tree: Tree | null, deadline: number, visit?: (token: Token) => boolean) {
  if (!tree) return;
  const cursor = tree.walk();
  try {
    if (tree.rootNode.hasError) return;
    const signature: (string | number)[] = [];
    const path: string[] = [];
    const levels: number[] = [];
    // An explicit cursor keeps deeply nested input off the JS call stack.
    while (true) {
      if (Date.now() > deadline) return;
      const type = cursor.nodeType;
      if (type !== 'SPACE') {
        const depth = cursor.currentDepth;
        const parent = path[depth - 1] ?? '';
        const level = (levels[depth - 1] ?? 0) + indent(parent, type);
        signature.push(depth, cursor.currentFieldId, type);
        if (cursor.gotoFirstChild()) {
          path[depth] = type;
          levels[depth] = level;
          continue;
        }
        signature.push(cursor.nodeText);
        if (visit && type !== 'NEWLINE' && !visit({
          type, parent, level, column: cursor.startPosition.column, start: cursor.startIndex, end: cursor.endIndex,
        })) return;
      }
      while (!cursor.gotoNextSibling()) {
        if (!cursor.gotoParent()) return signature;
      }
    }
  } finally {
    cursor.delete();
    tree.delete();
  }
}

export function formatInstructions(
  text: string, section: Span, dialect: Dialect, options: FormatOptions, range: Span,
  parse: (source: string) => Tree | null, maxLength: number,
): Edit[] {
  if (range.start >= range.end || range.end <= section.start || range.start >= section.end) return [];
  if (!Number.isSafeInteger(options.tabSize) || options.tabSize < 1 || options.tabSize > maxLength) return [];
  const unit = options.insertSpaces ? ' '.repeat(options.tabSize) : '\t';
  const source = text.slice(section.start, section.end);
  const edits: Edit[] = [];
  const labelLevels: number[] = [];
  const deadline = Date.now() + 1000;
  let length = text.length;
  let previous: Token | undefined;
  const before = inspect(parse(source), deadline, token => {
    // Only edit horizontal gaps between leaves. A multiline string or comment
    // is a single leaf, so all its contents and line endings remain intact.
    const left = previous;
    previous = token;
    const lineStart = token.start - token.column;
    const leading = !left || lineStart >= left.end;
    // A selection can start inside a label body.
    const level = leading && dialect === 'rc5' ? rc5LineLevel(token, labelLevels) : token.level;
    const gapStart = leading ? lineStart : left.end;
    const start = section.start + gapStart;
    const end = section.start + token.start;
    if (start < range.start || end > range.end || start === range.end) return true;
    const gap = source.slice(gapStart, token.start);
    if (!/^[ \t]*$/.test(gap)) return false;
    if (leading && unit.length * level > maxLength) return false;
    const newText = leading ? unit.repeat(level) : spacing(left, token, gap, dialect);
    if (newText !== gap) {
      length += newText.length - gap.length;
      if (length > maxLength) return false;
      edits.push({ start, end, newText });
    }
    return true;
  });
  if (!before || !edits.length) return [];

  // Verify exactly the requested edits, including partial selections.
  const parts: string[] = [];
  let offset = section.start;
  for (const edit of edits) {
    parts.push(text.slice(offset, edit.start), edit.newText);
    offset = edit.end;
  }
  parts.push(text.slice(offset, section.end));
  const after = inspect(parse(parts.join('')), deadline);
  return after && before.length === after.length && before.every((value, i) => value === after[i]) ? edits : [];
}
