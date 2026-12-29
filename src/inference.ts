import type { Tree } from 'web-tree-sitter';
import type { Span } from './analysis';
import type { Dialect } from './catalog';

// If both grammars reject an unfinished program, only use distinctive
// operands on instruction lines. Some application moves use P1 and VJ in
// both dialects, so restrict those cues to ordinary MOV instructions.
function inferFragment(source: string): Dialect | undefined {
  let rc4 = false, rc5 = false;
  for (const raw of source.split('\n')) {
    const line = raw.trimStart();
    if (/^MOV[JLCS]\b/.test(line)) {
      rc4 ||= /\b(?:PR?\d+\b|V[JLC]\s*=)/.test(line);
      rc5 ||= /\b(?:PR?\s*\[|V\s*=|FINE\b)/.test(line);
    } else if (/^(?:SET|ADD|SUB|MUL|DIV|IN|OUT|WAIT|IF|WHILE|FOR)\b/.test(line)) {
      rc4 ||= /\b(?:(?:[IRB]|PR?|Str)\d+|(?:IN|OT|OUT|S)#\d+|THEN)\b/.test(line);
      rc5 ||= /\b(?:[IRBHS]|PR?|DI|DO)\s*\[/.test(line);
    } else {
      rc4 ||= /^(?:(?:GOTO\s+)?(?:L\d+\b|(?:LABEL|L)\s+\d+)|[TU]F\s*#\d+)/.test(line);
      rc5 ||= /^(?:(?:GOTO|LABEL)\s+"|(?:SETFRAME|PAUSE)\b|(?:[IRBHS]|PR?)\s*\[)/.test(line);
    }
    if (rc4 && rc5) return;
  }
  return rc4 ? 'rc4' : rc5 ? 'rc5' : undefined;
}

export function inferDialect(
  text: string, section: Span, ignored: Span[], parse: (source: string, dialect: Dialect) => Tree | null,
): Dialect | undefined {
  // Keep quoted operands but discard their contents, including any embedded
  // line breaks. Neither comment conventions nor blank lines should decide.
  const parts: string[] = [];
  let offset = section.start;
  for (const { start, end } of ignored) {
    if (start < offset || start >= section.end) continue;
    parts.push(text.slice(offset, start));
    if (text[start] === '"') parts.push('""');
    offset = end;
  }
  parts.push(text.slice(offset, section.end));
  const source = parts.join('').replace(/^[ \t]*(?:(?:NOP|END)[ \t]*)?(?:\r?\n|$)/gm, '').trim();
  if (!source) return;

  // RC4 accepts fragments; provide the mandatory envelope for RC5 so a
  // missing NOP or END alone cannot turn a common instruction into RC4.
  function accepts(dialect: Dialect) {
    const tree = parse(dialect === 'rc5' ? 'NOP\n' + source + '\nEND' : source, dialect);
    if (!tree) return;
    try {
      return !tree.rootNode.hasError;
    } finally {
      tree.delete();
    }
  }
  const rc4 = accepts('rc4'), rc5 = accepts('rc5');
  if (rc4 === undefined || rc5 === undefined || (rc4 && rc5)) return;
  if (rc4 || rc5) return rc4 ? 'rc4' : 'rc5';
  return inferFragment(source);
}
