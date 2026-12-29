import type { Label, Span } from './analysis';
import type { Dialect } from './catalog';

// Keep numeric targets stable (L010, L 10 and LABEL 10 are aliases in RC4).
// Reserve them before assigning numbers to quoted names, including forward jumps.
function legacyLabels(labels: Label[]) {
  const result = new Map<string, string>();
  const used = new Set<number>();
  for (const { name } of labels) {
    const id = Number(/^L?(\d+)$/.exec(name)?.[1]);
    if (id >= 1 && id <= 999 && !used.has(id)) {
      used.add(id);
      result.set(name, 'L' + id);
    }
  }
  let next = 1;
  for (const { name, start, end } of labels) {
    if (result.has(name)) continue;
    while (used.has(next)) next++;
    if (next > 999) {
      return { start, end, error: 'RC4 only has 999 numeric labels. Reduce the number of labels before converting.' };
    }
    result.set(name, 'L' + next++);
  }
  return result;
}

const arithmetic: Record<string, string> = { ADD: '+', SUB: '-', MUL: '*', DIV: '/' };
const operations = Object.fromEntries(Object.entries(arithmetic).map(([key, value]) => [value, key]));
const modernNames: Record<string, string> = { Str: 'S', 'S#': 'S', 'IN#': 'DI', 'OT#': 'DO', 'OUT#': 'DO' };
const legacyNames: Record<string, string> = { S: 'Str', DI: 'IN#', DO: 'OT#' };

function modernOperand(value: string) {
  return value.replace(/\b(PR?|[IRB]|Str|S#|IN#|OT#|OUT#)(\d+)\b/g,
    (_, kind, index) => (modernNames[kind] ?? kind) + '[' + index + ']');
}

// RC4's grammar also accepts boolean words as arbitrary instruction operands.
// Only translate them to numbers in a digital I/O context.
function modernState(value: string) {
  return value === 'ON' ? '1' : value === 'OFF' ? '0' : modernOperand(value);
}

function legacyOperand(value: string) {
  return value.replace(/\b(PR?|[IRBS]|DI|DO)\[(\d+)\]/g,
    (_, kind, index) => (legacyNames[kind] ?? kind) + index);
}

function toModern(line: string): string | undefined {
  let match;
  if ((match = /^(?:SET )?([TU]F) *# *(\d+)$/.exec(line))) return 'SETFRAME ' + match[1] + ' ' + match[2];
  if ((match = /^(MOVJ|MOVL) (PR?\d+) (VJ|VL)= *(\S+) ACC= *(\S+) CNT= *(\S+)$/.exec(line))) {
    const [, cmd, point, speed, value, acc, cnt] = match;
    if (speed !== 'V' + cmd.at(-1)) return;
    return cmd + ' ' + modernOperand(point) + ' V = ' + modernOperand(value) + ' ACC = ' + acc +
      (cnt === '0' ? ' FINE' : ' CNT = ' + cnt);
  }
  if ((match = /^SET (\S+?)(?: *= *| )(\S+)$/.exec(line))) {
    const dest = modernOperand(match[1]), value = modernOperand(match[2]);
    if (/^(DI|DO)\[/.test(value)) return 'IN ' + dest + ' = ' + value;
    if (/^[IRB]\[/.test(dest)) return dest + ' = ' + value;
    return 'SET ' + dest + ' ' + value;
  }
  if ((match = /^(ADD|SUB|MUL|DIV|INC|DEC) ([IRB]\d+)(?: (\S+))?$/.exec(line))) {
    const [, cmd, reg, value] = match;
    const dest = modernOperand(reg);
    if (cmd === 'INC' || cmd === 'DEC') return value ? undefined : dest + ' = ' + dest + (cmd === 'INC' ? ' + 1' : ' - 1');
    if (value) return dest + ' = ' + dest + ' ' + arithmetic[cmd] + ' ' + modernOperand(value);
  }
  if ((match = /^OUT ((?:OT|OUT)#\d+) *= *(\S+)$/.exec(line))) {
    return 'OUT ' + modernOperand(match[1]) + ' ' + modernState(match[2]);
  }
  if ((match = /^WAIT ((?:IN|OT|OUT)#\d+) *={1,2} *(\S+) T= *(\S+)$/.exec(line))) {
    return 'WAIT ' + modernOperand(match[1]) + ' = ' + modernState(match[2]) + ' T = ' + modernOperand(match[3]);
  }
  if ((match = /^(IF THEN|IF|WHILE|ELSE ?IF) (\S+?) *(<>|==|>=|<=|=|>|<) *(\S+)$/.exec(line))) {
    const [, cmd, left, op, right] = match;
    return (cmd.startsWith('ELSE') ? 'ELSEIF ' : 'IF ') + modernOperand(left) + ' ' +
      (op === '=' ? '==' : op === '<>' ? '!=' : op) + ' ' +
      (/^(IN|OT|OUT)#/.test(left) ? modernState(right) : modernOperand(right));
  }
}

function toLegacy(line: string): string | undefined {
  let match;
  if ((match = /^SETFRAME ([TU]F) (\d+)$/.exec(line))) return match[1] + ' #' + match[2];
  if ((match = /^(MOVJ|MOVL) (PR?\[\d+\]) V *= *(\S+) ACC *= *(\S+) (?:FINE|CNT *= *(\S+))$/.exec(line))) {
    const [, cmd, point, value, acc, cnt] = match;
    return cmd + ' ' + legacyOperand(point) + ' V' + cmd.at(-1) + '=' + legacyOperand(value) +
      ' ACC=' + acc + ' CNT=' + (cnt ?? '0');
  }
  if (/^SET \S+ \S+$/.test(line)) return legacyOperand(line);
  if ((match = /^(?:IN )?(\w+\[\d+\]) *= *(\w+\[\d+\]|-?[\d.]+)$/.exec(line))) {
    return 'SET ' + legacyOperand(match[1]) + ' ' + legacyOperand(match[2]);
  }
  if ((match = /^([IRB]\[\d+\]) *= *\1 *([-+*/]) *([IRB]\[\d+\]|-?[\d.]+)$/.exec(line))) {
    return operations[match[2]] + ' ' + legacyOperand(match[1]) + ' ' + legacyOperand(match[3]);
  }
  if ((match = /^OUT (DO\[\d+\]) (\S+)$/.exec(line))) {
    return 'OUT ' + legacyOperand(match[1]) + '=' + legacyState(match[2]);
  }
  if ((match = /^WAIT ((?:DI|DO)\[\d+\]) *= *(\S+) T *= *(\S+)$/.exec(line))) {
    return 'WAIT ' + legacyOperand(match[1]) + '=' + legacyState(match[2]) + ' T=' + legacyOperand(match[3]);
  }
  if ((match = /^(IF|ELSEIF) (\S+) (==|!=|>=|<=|>|<) (\S+)$/.exec(line))) {
    const [, cmd, left, op, right] = match;
    return (cmd === 'IF' ? 'IF THEN ' : 'ELSEIF ') + legacyOperand(left) +
      (op === '==' ? '=' : op === '!=' ? '<>' : op) +
      (/^D[IO]\[/.test(left) ? legacyState(right) : legacyOperand(right));
  }
}

function legacyState(value: string) {
  return value === '1' ? 'ON' : value === '0' ? 'OFF' : legacyOperand(value);
}

interface Translation {
  candidate: string;
  warnings: string[];
  origin(offset: number): Span;
}

function unsupported(code: string, modern: boolean): string {
  if (/^MOVC\b/.test(code)) return 'Convert MOVC manually. RC4 uses two points and RC5 uses one.';
  const move = /^MOV([JL])\b/.exec(code);
  if (move) {
    const parameters = modern ? 'V' + move[1] + ', ACC and CNT' : 'V, ACC and FINE or CNT';
    return 'Automatic conversion requires a fixed P or PR target with ' + parameters + ' and no extra options.';
  }
  if (modern && /^(ADD|SUB|MUL|DIV)\b/.test(code)) {
    return 'Automatic conversion requires an I, R or B destination and one additional operand.';
  }
  if (!modern && /^[IRB]\s*\[/.test(code)) {
    return 'RC4 conversion supports simple assignments and in-place arithmetic with one additional operand.';
  }
  if (/^CALL\b/.test(code)) return 'Only a direct CALL with a plain job identifier can be converted.';
  return 'Automatic conversion to ' + (modern ? 'RC5' : 'RC4') + ' does not support this instruction or operand form.';
}

// Translate complete, parsed instructions. Unsupported forms abort the entire
// conversion instead of leaving a mixture of the two dialects in the editor.
export function rewriteInstructions(source: string, from: Dialect, labels: Label[]): Translation | (Span & { error: string }) {
  const modern = from === 'rc4';
  const targets = modern ? undefined : legacyLabels(labels);
  if (targets && 'error' in targets) return targets;
  const warnings = new Set<string>();
  if (targets && labels.some(label => label.name !== targets.get(label.name))) {
    warnings.add('RC4 uses numeric labels. Review the renamed labels and their jump targets.');
  }
  let index = 0;
  const convert = (raw: string, start: number): string | undefined => {
    const label = labels[index];
    if (label && label.start < start + raw.length) {
      index++;
      // RC4 permits multiple statements on a line. Never discard adjacent
      // instructions or consume only part of a multiline target.
      if (label.start < start || label.end > start + raw.length || raw.slice(label.end - start).trim()) return;
      const prefix = raw.slice(0, label.start - start).trim();
      const target = modern ? '"' + (/^\d+$/.test(label.name) ? 'L' : '') + label.name + '"' : targets?.get(label.name);
      if (!target) return;
      if (label.definition) {
        if (prefix !== (modern ? '' : 'LABEL')) return;
        return modern ? 'LABEL ' + target : target;
      }
      if (prefix === 'GOTO') return 'GOTO ' + target;
      const branch = normalize(prefix);
      if (modern ? !/^(IF|WHILE) /.test(branch) : !branch.endsWith(' : GOTO')) return;
      const condition = modern ? toModern(branch) : toLegacy(branch.replace(/ : GOTO$/, ''));
      if (!condition?.startsWith('IF ')) return;
      return modern ? condition + ' : GOTO ' + target : condition.replace(/^IF THEN /, 'IF ') + ' ' + target;
    }
    const quote = raw.indexOf('"');
    if (quote >= 0) {
      const prefix = normalize(raw.slice(0, quote)).replace(/ *= *$/, '');
      const literal = raw.slice(quote).trimEnd();
      if (!/^SET (?:Str\d+|S#\d+|S\[\d+\])$/.test(prefix) || !/^"[^"]*"$/.test(literal)) return;
      return (modern ? modernOperand(prefix) : legacyOperand(prefix)) + ' ' + literal;
    }
    const line = normalize(raw);
    if (/^(NOP|END|RET|ELSE|ENDIF|CALL [a-zA-Z_]\w*|DELAY T *= *[\d.]+)$/.test(line)) return line;
    return modern ? toModern(line) : toLegacy(line);
  };

  // A quoted literal may span lines and contain comment markers. Keep its
  // contents verbatim. RC5 only permits ordinary comments on their own lines.
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const lines: (Span & { text: string })[] = [];
  let start = 0, block = false;
  for (const match of source.matchAll(/"[^"]*"|\/\/[^\r\n]*|;[^\r\n]*|! [^\r\n]*|\r?\n|$/g)) {
    const token = match[0];
    if (token.startsWith('"')) continue;
    const raw = source.slice(start, match.index);
    if (token && !token.endsWith('\n')) {
      const content = token.startsWith('//') ? token.slice(2) : token.slice(1);
      lines.push({ start: match.index, end: match.index + token.length,
        text: '//' + (content.startsWith(' ') ? '' : ' ') + content });
    }
    const code = raw.trim();
    if (code) {
      const offset = start + raw.indexOf(code);
      const span = { start: offset, end: offset + code.length };
      const line = convert(raw, start);
      if (!line) return { ...span, error: unsupported(code, modern) };
      // The legacy grammar accepts nested blocks but RC4 IF THEN cannot nest.
      if (!modern && line.startsWith('IF THEN ')) {
        if (block) return { ...span, error: 'RC4 cannot nest IF THEN blocks. Flatten the conditions before converting.' };
        block = true;
      }
      if (line === 'ENDIF') block = false;
      if (/^MOV[JL] /.test(line) && (modern ? line : code).endsWith('FINE')) {
        const mapping = modern ? 'RC4 CNT=0 to RC5 FINE' : 'RC5 FINE to RC4 CNT=0';
        warnings.add('Conversion maps ' + mapping + '. Review motion stops on the target controller.');
      }
      lines.push({ ...span, text: line });
    }
    start = match.index + token.length;
  }
  if (index !== labels.length) {
    const { start, end } = labels[index];
    return { start, end, error: 'Place each label and branch on its own line before converting.' };
  }
  if (modern) {
    // Move only exterior comments inside the required RC5 program envelope.
    const header = lines.findIndex(line => line.text === 'NOP');
    const footer = lines.findIndex(line => line.text === 'END');
    if (header >= 0 && lines.slice(0, header).some(line => !line.text.startsWith('//'))) {
      return { ...lines[header], error: 'NOP must be the first instruction.' };
    }
    if (footer >= 0 && lines.slice(footer + 1).some(line => !line.text.startsWith('//'))) {
      return { ...lines[footer], error: 'END must be the last instruction.' };
    }
    const last = footer >= 0 ? lines.splice(footer, 1)[0] : { start: source.length, end: source.length, text: 'END' };
    const first = header >= 0 ? lines.splice(header, 1)[0] : { start: 0, end: 0, text: 'NOP' };
    lines.unshift(first);
    lines.push(last);
  }
  // A target parser error must point back into the original file, even after
  // wrapping a fragment, moving a comment or preserving a multiline literal.
  return {
    candidate: lines.map(line => line.text).join(eol),
    warnings: [...warnings],
    origin(offset) {
      for (const line of lines) {
        offset -= line.text.length + eol.length;
        if (offset < 0) return line;
      }
      return lines[lines.length - 1];
    },
  };
}

function normalize(code: string) {
  return code.trim().replace(/[ \t]+/g, ' ').replace(/ *\[ *(\d+) *\]/g, '[$1]').replace(/- +(?=\d)/g, '-');
}
