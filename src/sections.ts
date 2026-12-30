import type { Analysis, Span } from './analysis';

export const maxLength = 1_000_000;

// Mirror treesitter4robotcode.rc5_syntax_graph.instruction_source. Header
// metadata is free text, but a marker inside a quoted instruction is data.
export function instructions(text: string, result: Analysis): Span {
  const tokens = /\/\/[^\n]*|;[^\n]*|! [^\n]*|"[^"]*(?:"|$)|^[ \t]*#(JOB|INST|PARAM)[ \t]*\r?(?:\n|$)/gm;
  // Match the first marker after a UTF-8 BOM without losing a UTF-16 offset.
  const source = text.startsWith('\uFEFF') ? ' ' + text.slice(1) : text;
  let start = 0;
  let match;
  while ((match = tokens.exec(source))) {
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
