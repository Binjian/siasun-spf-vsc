import { CompletionItem, CompletionItemKind, InsertTextFormat, Range, SignatureHelp, TextEdit } from 'vscode-languageserver/node';
import type { Analysis } from './analysis';
import { catalog, Dialect } from './catalog';

interface Operand {
  label: string;
  refs?: string[];
  choices?: string[];
}

// The same operand order drives signature highlighting and completion.
function operands(command: string, rc4: boolean, args: string): Operand[] | undefined {
  const points = ['P', 'PR'];
  const numbers = rc4 ? ['I', 'R', 'B'] : ['I', 'R', 'B', 'H'];
  const integers = ['I', 'B', 'H'];
  const outputs = rc4 ? ['OT#', 'OG#'] : ['DO', 'GOB', 'GOH', 'GOI', 'GOF'];
  const ports = rc4 ? ['IN#', 'IG#', ...outputs] : ['DI', 'GIB', 'GIH', 'GII', 'GIF', ...outputs];
  const timeout = { label: rc4 ? 'T=seconds' : 'T = seconds', choices: ['T='], refs: rc4 ? numbers : integers };
  switch (command) {
    case 'AND': case 'OR': case 'NOT':
      if (rc4) return [{ label: 'destination', refs: ['B'] }, { label: 'source', refs: ['B'] }];
      return;
    case 'SETP':
      if (!rc4) return [{ label: 'position', refs: points }, { label: 'property', choices: ['CFG', 'TN', 'FRAME'] }];
      return;
    case 'ARCC':
      if (rc4) return [{ label: 'point', refs: points }, { label: 'VC=speed', choices: ['VC='], refs: numbers },
        { label: 'ACC=percent', choices: ['ACC='] }, { label: 'CNT=level', choices: ['CNT='] }];
      return;
    case 'MOVJ': case 'MOVL': case 'MOVC': case 'MOVS': {
      if (rc4 && command === 'MOVS') return;
      const speed = rc4 ? 'V' + command.slice(-1) : 'V';
      const via = rc4 && command === 'MOVC' ? [{ label: 'via', refs: points }] : [];
      return [
        ...via, { label: rc4 ? 'Pn | PRn' : 'P[n] | PR[n]', refs: points },
        { label: speed + (rc4 ? '=speed' : ' = speed'), choices: [speed + '='], refs: numbers },
        { label: rc4 ? 'ACC=percent' : 'ACC = percent', choices: ['ACC='] },
        { label: rc4 ? 'CNT=level' : 'FINE | CNT = level', choices: rc4 ? ['CNT='] : ['FINE', 'CNT='] },
      ];
    }
    case 'OUT':
      return rc4
        ? [{ label: 'OT#n', refs: outputs }, { label: '=ON | OFF', choices: ['ON', 'OFF'] }]
        : [{ label: 'DO[n] | group', refs: outputs }, { label: 'value', refs: numbers },
          { label: '[T | DIS = interval]', choices: ['T=', 'DIS='], refs: integers }];
    case 'IN':
      if (!rc4) return [{ label: 'I[n] | R[n]', refs: ['I', 'R'] }, { label: '= port', refs: ports }];
      return;
    case 'WAIT':
      return [{ label: 'port', refs: ports }, rc4 ? { label: '=ON | OFF', choices: ['ON', 'OFF'] }
        : { label: '= value', refs: integers }, timeout];
    case 'DELAY': return [{ ...timeout, refs: rc4 ? undefined : numbers }];
    case 'SETFRAME':
      if (!rc4) return [{ label: 'TF | UF | ET', choices: ['TF', 'UF', 'ET'] },
        /^ET\b/i.test(args) ? { label: '1–8' } : { label: 'index', refs: integers }];
      return;
    case 'TF': case 'UF':
      if (rc4) return [{ label: '#n', choices: ['#'] }];
      return;
    case 'SET': {
      const strings = rc4 ? ['Str', 'S#'] : ['S'];
      const point = /^PR?(?:\d+(?:\.\d+)?|\[.+\])$/i.test(args.split(' ', 1)[0]);
      const refs = point ? points : /^S/i.test(args) ? strings : numbers;
      return [{ label: 'destination', refs: [...numbers, ...strings, ...points] }, { label: 'source', refs }];
    }
    case 'ADD': case 'SUB':
      if (rc4) return [{ label: 'register', refs: numbers }, { label: 'value', refs: numbers }];
      return;
    case 'IF': case 'WHILE': {
      const right = !rc4 && /[=<>]/.test(args.split(/ (?:AND|OR) /i).at(-1)!);
      const then = rc4 && command === 'IF' && !args.includes(' ');
      if (rc4 && /[<>=] *[^ <>=]+ /.test(args)) return [{ label: 'condition and jump target' }];
      return [{ label: 'condition', refs: right ? numbers : [...numbers, ...ports], choices: then ? ['THEN'] : [] }];
    }
    case 'FOR':
      if (!rc4) return [
        { label: 'counter', refs: integers }, { label: '= start', refs: integers }, { label: 'test', refs: integers },
        { label: 'comparison' }, { label: 'limit', refs: integers }, { label: 'STEP', choices: ['STEP'] }, { label: 'step' },
      ];
      return;
    case 'LABEL': return [{ label: rc4 ? 'name' : '"name"' }];
    case 'GOTO': return [{ label: rc4 ? 'Lnumber' : '"label"' }];
    case 'CALL': return [{ label: rc4 ? 'job' : 'job.spf' }];
  }
}

function context(text: string, offset: number, dialect: Dialect, analysis: Analysis) {
  if (analysis.issues.some(issue => issue.kind === 'limit' || text.slice(issue.start, issue.end).trim() === '#JOB')) return;
  const start = text.lastIndexOf('\n', offset - 1) + 1;
  const rc4 = dialect === 'rc4';
  const prefix = text.slice(start, offset);
  const line = rc4 ? prefix : prefix.replace(/^\s*(?:IF|MOV[JLC])\b[^":]*:/i, '');
  const match = /^\s*(\w+)\s+(.*)$/.exec(line);
  if (!match) return;
  const command = match[1].toUpperCase(), args = match[2];
  const quoted = !rc4 && command === 'GOTO' && /^"[^"]*$/.test(args);
  if (analysis.ignored.some(span => span.start < offset && span.end > start &&
      !(quoted && span.start === offset - args.length))) return;
  // Treat spaced or compact key=value assignments as a single parameter.
  // An equals sign between two operands (e.g. WAIT) is a separator instead.
  const binary = command === 'WAIT' || command === 'FOR' || command === (rc4 ? 'OUT' : 'IN');
  let normalized = args.replace(/\s+/g, ' ').replace(/ ?\[ ?/g, '[').replace(/ ]/g, ']').replace(/(?<![<>]) ?= ?/g, '=');
  const params = operands(command, rc4, normalized);
  if (!params) return;
  if (binary) normalized = normalized.replace('=', ' ');
  const words = normalized.split(' ');
  let index = words.length - 1;
  if (index && !words[index] && params[index - 1]?.choices?.includes(words[index - 1].toUpperCase() + '=')) index--;
  const word = words[index];
  if (command === 'GOTO' || command === 'IF' || command === 'WHILE') index = 0;
  return { start, command, args, params, index, binary, word, rc4 };
}

export function signatureHelp(text: string, offset: number, dialect: Dialect, analysis: Analysis): SignatureHelp | null {
  const ctx = context(text, offset, dialect, analysis);
  if (!ctx || !ctx.params[ctx.index]) return null;
  const { command, params, index } = ctx;
  const documentation = catalog(dialect).find(entry => entry.label === command)?.description;
  const label = [command, ...params.map(p => p.label)].join(' ');
  return { signatures: [{ label, documentation, parameters: params.map(({ label }) => ({ label })) }],
    activeSignature: 0, activeParameter: index };
}

// Scan references in source order with a moving cursor over metadata,
// comments and strings. This also works before an instruction parses.
function* visible(text: string, { ignored }: Analysis, pattern: RegExp) {
  let i = 0;
  for (const match of text.matchAll(pattern)) {
    while (i < ignored.length && ignored[i].end <= match.index) i++;
    if (i === ignored.length || ignored[i].start > match.index) yield match;
  }
}

// Read the entire token from its beginning, even when the cursor is inside
// a spaced or nested index. Never extend a completion onto another line.
function operandEnd(text: string, from: number, offset: number, jump: boolean, rc4: boolean) {
  const rest = text.slice(from);
  if (jump) {
    const pattern = rc4 ? /^[ \t]*(?:(?:LABEL|L)[ \t]+)?-?[\w.]*/i : /^[ \t]*(?:"[^"\r\n]*"?|[\w.]*)/;
    return from + pattern.exec(rest)![0].length;
  }
  if (/^[^\w.# \t\r\n]/.test(rest) || (from === offset && /^[ \t]+\S/.test(rest))) return;
  const head = /^(?:#[ \t]*\d+|[\w.#]+)/.exec(rest)?.[0] ?? '';
  let end = from + head.length;
  const bracket = /^[ \t]*\[/.exec(text.slice(end));
  if (bracket) {
    if (rc4 || !head) return;
    end += bracket[0].length;
    let depth = 1;
    while (depth && end < text.length && /[I\d\[\] \t]/.test(text[end])) {
      if (text[end] === '[') depth++;
      if (text[end] === ']') depth--;
      end++;
    }
    if (depth && end > offset) return;
  }
  if (end < offset && text.slice(end, offset).trim()) return;
  return Math.max(end, offset);
}

export function operandCompletions(
  text: string, offset: number, dialect: Dialect, analysis: Analysis, jobs: readonly string[], snippets = true,
): CompletionItem[] {
  const ctx = context(text, offset, dialect, analysis);
  if (!ctx || !ctx.params[ctx.index]) return [];
  const { start, command, args, params, index, binary, word, rc4 } = ctx;
  const { choices } = params[index];
  let { refs } = params[index];
  const jump = command === 'GOTO';
  // Replace the complete operand, including an auto-inserted ] or quote.
  // Keep any existing assignment, comment and later arguments untouched.
  const partial = (jump ? args : word.slice(word.lastIndexOf('=') + 1)).toUpperCase();
  let from = jump ? offset - args.length : offset;
  if (!jump) {
    let remaining = partial.length;
    while (remaining && from > start) if (!/\s/.test(text[--from])) remaining--;
  }
  const to = operandEnd(text, from, offset, jump, rc4);
  if (to === undefined || to < offset) return [];
  const current = text.slice(from, to).replace(/[ \t]/g, '').toUpperCase();
  if (/^(?:IF|WHILE)$/.test(command) && /^(?:AND|OR|THEN)$/.test(current)) return [];
  // An existing source constrains which SET destinations can accept it.
  if (!rc4 && command === 'SET' && index === 0 && /^(?:\.|[ \t]+\S)/.test(text.slice(to))) {
    const family = /^PR?\[/.test(current) ? /^PR?$/ : /^S\[/.test(current) ? /^S$/ : /^[IRBH]$/;
    refs = refs?.filter(ref => family.test(ref));
  }
  const assigned = /^[ \t]*=/.test(text.slice(to));
  let line = 0;
  for (let i = 0; i < start; i++) if (text[i] === '\n') line++;
  const range = Range.create(line, from - start, line, to - start);
  const items = new Map<string, CompletionItem>();
  const separator = binary && index === 1 && !args.includes('=') ? (rc4 ? '=' : '= ') : '';
  function add(label: string, kind: CompletionItemKind, description: string, value = label, snippet = false) {
    const filterText = jump && !rc4 && partial && !partial.startsWith('"') ? label.slice(1, -1) : label;
    if (items.has(label) || !filterText.toUpperCase().startsWith(partial)) return;
    const insertText = separator + value;
    items.set(label, { label, kind, filterText, detail: dialect.toUpperCase() + ' · ' + description, insertText,
      insertTextFormat: snippet ? InsertTextFormat.Snippet : InsertTextFormat.PlainText,
      textEdit: TextEdit.replace(range, insertText) });
  }
  if (jump) {
    function target(name: string) {
      if (!name || /[\r\n"]/.test(name)) return;
      const leader = /^(LABEL\s+|L\s+)/.exec(partial)?.[0] ?? (/^\d+$/.test(name) ? 'L' : 'LABEL ');
      const label = rc4 ? leader + name : '"' + name + '"';
      add(label, CompletionItemKind.Reference, 'Local label');
    }
    for (const label of analysis.labels) if (label.definition) target(label.name);
    // Error recovery can absorb the next label into an incomplete GOTO.
    const pattern = rc4 ? /^[ \t]*(?:L(\d+)|(?:LABEL|L)[ \t]+(\w+))\b(?!\.)/gm : /^[ \t]*LABEL[ \t]+"([^"\r\n]+)"/gm;
    for (const match of visible(text, analysis, pattern)) {
      const name = match[1] ?? match[2];
      target(rc4 ? name.replace(/^0+(?=\d)/, '') : name);
    }
  } else if (command === 'CALL') {
    for (const file of jobs) {
      const job = rc4 ? file.replace(/\.(?:spf|txt)$/i, '') : file;
      if ((rc4 ? /^[a-z_]\w*$/i : /^\w+(?:\.\w+)*$/).test(job)) add(job, CompletionItemKind.File, 'Workspace job');
    }
  } else {
    if ((command === 'SETFRAME' && index === 1) || (rc4 && /^(?:TF|UF)$/.test(command))) {
      const frame = rc4 ? command : args.trim().split(/\s+/)[0].toUpperCase();
      const framePattern = rc4 ? /^[ \t]*(TF|UF)[ \t]+#[ \t]*(\d+)\b/gm : /^[ \t]*SETFRAME[ \t]+(TF|UF|ET)[ \t]+(\d+)\b/gm;
      for (const [, type, number] of visible(text, analysis, framePattern)) {
        if (type === frame && (type !== 'ET' || /^[1-8]$/.test(number))) {
          add((rc4 ? '#' : '') + number, CompletionItemKind.Value, type + ' frame used in this file');
        }
      }
    }
    if (!word.includes('=')) {
      for (const choice of choices ?? []) {
        const key = choice.replace(/=$/, '');
        if (current === 'FINE' && choice.endsWith('=')) continue;
        if (choice === '#' && /^#\d/.test(current)) continue;
        if (choice === 'ET' && /^[ \t]+(?![1-8]\b)\S/.test(text.slice(to))) continue;
        if (choice === 'THEN' && current && !'THEN'.startsWith(current)) continue;
        if (assigned && !choice.endsWith('=')) continue;
        const assign = choice.endsWith('=') && !assigned;
        const description = catalog(dialect).find(entry => entry.label === key)?.description ?? params[index].label;
        add(key, CompletionItemKind.Keyword, description, key + (assign ? rc4 ? '=' : ' = ' : ''));
      }
    }
    if (refs && (!choices?.some(c => c.endsWith('=')) || word.includes('='))) {
      const pattern = rc4 ? /\b([A-Za-z]+#?)\d+(?:\.\d+)?\b(?!\.)/g
        : /\b([A-Z]+)[ \t]*\[[ \t]*(?:I[ \t]*\[[ \t]*\d+[ \t]*]|\d+)[ \t]*]/g;
      for (const match of visible(text, analysis, pattern)) {
        if (refs.includes(match[1])) add(match[0].replace(/\s/g, ''), CompletionItemKind.Variable, 'Used in this file');
      }
      for (const site of analysis.sites ?? []) {
        if (!site.definition || site.kind !== 'point') continue;
        const bank = site.name.startsWith('PR') ? 'PR' : 'P';
        if (!refs.includes(bank)) continue;
        const label = rc4 ? site.name : bank + '[' + site.name.slice(bank.length) + ']';
        add(label, CompletionItemKind.Variable, 'Taught in this job');
      }
      for (const ref of refs) {
        const label = rc4 ? ref : ref + '[]';
        const value = snippets ? ref + (rc4 ? '$1' : '[$1]') : label;
        add(label, CompletionItemKind.Variable, 'Enter an index', value, snippets);
      }
    }
  }
  return [...items.values()];
}
