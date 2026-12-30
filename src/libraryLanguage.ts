import type { Node } from 'web-tree-sitter';
import { CompletionItem, CompletionItemKind, InsertTextFormat } from 'vscode-languageserver/node';
import type { Analysis } from './analysis';
import type { Dialect } from './catalog';
import type { LibraryCatalog, LibraryType } from './editorTools';

type API = LibraryCatalog[string]['functions'][string];
type Value = { owner: string; type: LibraryType; start: number };
export type LibraryValues = Map<string, Value>;
const scalar = (kind: string): LibraryType => ({ kind, fields: [], length: 0, name: '' });
const integer = scalar('INT');
const inputs = (fn: API) => fn.result_type ? fn.input_types : fn.parameters.map(() => integer);
const id = (name: unknown) => typeof name === 'string' && /^[A-Za-z_]\w*$/.test(name);
const primitive = (kind: string) => ['INT', 'BOOL', 'REAL', 'DOUBLE'].includes(kind);

function validType(t: LibraryType): boolean {
  if (!t || typeof t.name !== 'string' || !Array.isArray(t.fields) || !Number.isInteger(t.length)) return false;
  if (primitive(t.kind)) return !t.name && !t.fields.length && !t.length;
  if (t.length) {
    if (t.fields.length || t.length < 1 || t.length > 64) return false;
    if (t.kind === 'STRING') return !t.name;
    if (t.kind === 'BUFFER') return t.name === 'BYTE';
    if (t.kind === 'INOUT') return primitive(t.name) || t.name === 'BYTE';
    return t.kind === 'ARRAY' && primitive(t.name);
  }
  if (!id(t.name)) return false;
  if (t.kind === 'HANDLE') return !t.fields.length;
  if (!['STRUCT', 'ENUM'].includes(t.kind) || !t.fields.length || t.fields.length > 64) return false;
  const names = new Set<string>();
  for (const pair of t.fields) {
    if (!Array.isArray(pair) || pair.length !== 2 || !id(pair[0]) || names.has(pair[0])) return false;
    names.add(pair[0]);
    const v = pair[1];
    if (t.kind === 'STRUCT' ? !primitive(v) : typeof v !== 'string' || !/^(?:0|-?[1-9]\d{0,9})$/.test(v) ||
        Number(v) < -2147483648 || Number(v) > 2147483647) return false;
  }
  return true;
}

// Standalone LSP clients can also supply inert signatures. Never treat an
// inherited property as a manifest name, an export or a snippet placeholder.
export function libraryCatalog(value?: LibraryCatalog) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  for (const [name, lib] of Object.entries(value)) {
    if (!id(name) || !lib || !['c', 'cpp', 'rust'].includes(lib.language) ||
        !['static', 'dynamic'].includes(lib.link) || !lib.functions || typeof lib.functions !== 'object') return;
    for (const [name, api] of Object.entries(lib.functions)) {
      if (!id(name) || !api || !Array.isArray(api.parameters) || !api.parameters.every(id) ||
          !Array.isArray(api.input_types)) return;
      if (api.result_type === null && !api.input_types.length) continue;
      if (!api.result_type || !validType(api.result_type) || api.result_type.length ||
          api.input_types.length !== api.parameters.length || !api.input_types.every(validType) ||
          api.input_types.reduce((n, t) => n + (t.kind === 'STRUCT' ? t.fields.length : t.length || 1), 0) > 256) return;
    }
  }
  return value;
}

function own<T>(record: Record<string, T> | undefined, name: string): T | undefined {
  return record && Object.hasOwn(record, name) ? record[name] : undefined;
}

function describe(type: LibraryType): string {
  if (type.kind === 'ARRAY') return type.name + '[' + type.length + ']';
  if (type.kind === 'STRING') return 'STRING[' + type.length + ' UTF-8 bytes]';
  if (type.kind === 'BUFFER' || type.kind === 'INOUT') return type.kind + ' ' + type.name + '[' + type.length + ']';
  if (type.kind === 'ENUM') return 'ENUM ' + type.name + ' { ' + type.fields.map(pair => pair.join('=')).join(', ') + ' }';
  if (type.kind === 'HANDLE') return 'HANDLE ' + type.name;
  if (type.kind === 'STRUCT') return type.name + ' { ' + type.fields.map(([k, v]) => k + ': ' + v).join(', ') + ' }';
  return type.kind;
}

export function signature(owner: string, name: string, fn: API) {
  const types = inputs(fn);
  const parameters = fn.parameters.map((key, i) => ({ label: key + ': ' + describe(types[i]) }));
  return {
    label: owner + '.' + name + '(' + parameters.map(p => p.label).join(', ') + ') → ' +
      describe(fn.result_type ?? integer),
    parameters,
  };
}

function source(lib: LibraryCatalog[string]) {
  return (lib.language === 'cpp' ? 'C++' : lib.language === 'rust' ? 'Rust' : 'C') + ' · ' + lib.link;
}

const isReal = (kind: string) => kind === 'REAL' || kind === 'DOUBLE';
const slot = (value: string) => value.replace(/^([IR])(?:\[(\d+)\]|(\d+))$/, (_, bank, a, b) => bank + Number(a ?? b));
const bank = (name: string) => /^([IBR]|PR?)(?:\d+|\[\d+\])$/.exec(name)?.[1];
const literal = (node: Node) => /^-?\s*\d+$/.test(node.text) ? Number(node.text.replace(/\s/g, '')) : undefined;

function acceptsResult(destination: string, kind: string) {
  if (destination.startsWith('$')) return !['INT', 'BOOL', 'ENUM'].includes(kind);
  const target = bank(destination);
  if (!target) return true; // A profile or procedure alias needs the compiler.
  return (primitive(kind) || kind === 'ENUM') && target === (isReal(kind) ? 'R' : 'I');
}

function compatible(value: Value, expected: LibraryType, owner: string) {
  const type = value.type;
  return type.kind === expected.kind && type.name === expected.name &&
    (type.kind !== 'HANDLE' || value.owner === owner) &&
    (type.kind !== 'STRUCT' || JSON.stringify(type.fields) === JSON.stringify(expected.fields));
}

// These checks only use parsed operands and the user's in-memory catalog.
// Procedure specialization, profiles and constant folding belong to the compiler.
export function indexLibraries(root: Node, analysis: Analysis, catalog: LibraryCatalog | undefined,
  warn: (node: Node, message: string) => void) {
  const sites = analysis.sites!;
  const imported = new Set(sites.filter(s => s.kind === 'library').map(s => s.name));
  const values: LibraryValues = analysis.libraryValues = new Map();
  const aliases: Map<string, string> = analysis.libraryAliases = new Map();
  const constants = new Set<string>();
  if (catalog) for (const item of root.namedChildren) {
    if (!item || item.hasError) continue;
    if (item.type === 'alias') aliases.set(item.childForFieldName('name')!.text, item.childForFieldName('address')!.text);
    if (item.type === 'constant') constants.add(item.childForFieldName('name')!.text);
  }
  // Procedure parameters shadow global aliases. Their actual registers are
  // known only when the compiler specializes a call.
  const parameters = new Set<string>();
  const resolve = (name: string) => parameters.has(name) ? name : aliases.get(name) ?? name;
  const writes = new Set<string>();
  const declared = new Set<string>();
  if (catalog) for (const item of root.descendantsOfType('library_local')) {
    if (item && item.parent?.childForFieldName('destination')?.id === item.id) declared.add(item.text);
  }
  const add = (node: Node, kind: 'library' | 'api' | 'local', detail?: string, definition = false, scope?: string) =>
    sites.push({ name: node.text, kind, detail, definition, start: node.startIndex, end: node.endIndex, scope });

  function check(node: Node, expected: LibraryType, owner: string) {
    const wrong = () => warn(node, 'Expected ' + describe(expected) + ' for ' + owner + '.');
    if (expected.kind === 'STRING') {
      if (node.type !== 'library_string') return wrong();
      const text: string = JSON.parse(node.text);
      if (/[\uD800-\uDFFF]/u.test(text)) warn(node, 'Invalid Unicode surrogate in STRING.');
      else if (text.includes('\0')) warn(node, 'STRING cannot contain NUL.');
      else if (Buffer.byteLength(text) > expected.length) warn(node, 'STRING exceeds ' + expected.length + ' UTF-8 bytes.');
      return;
    }
    if (expected.kind === 'ENUM') {
      if (node.type === 'library_string') {
        const name = JSON.parse(node.text);
        if (!expected.fields.some(([key]) => key === name)) warn(node, 'Unknown ENUM ' + expected.name + ' member.');
      } else if (node.type === 'address' || node.type === 'identifier') {
        const target = bank(resolve(node.text));
        if (target ? target !== 'I' : node.type === 'address') wrong();
      } else {
        const value = literal(node);
        if (value === undefined) return wrong();
        if (!expected.fields.some(([, v]) => Number(v) === value)) warn(node, 'Unknown ENUM ' + expected.name + ' value.');
      }
      return;
    }
    if (node.type === 'library_string') return wrong();
    if (['ARRAY', 'INOUT', 'BUFFER'].includes(expected.kind)) {
      const items = node.childrenForFieldName('element');
      if (node.type !== 'library_array' || items.length !== expected.length) return wrong();
      for (const item of items) {
        if (!item) continue;
        if (expected.kind === 'INOUT') {
          const target = isReal(expected.name) ? 'R' : 'I';
          const register = resolve(item.text);
          const key = slot(register);
          const deferred = item.type === 'identifier' && (parameters.has(item.text) ||
            (!aliases.has(item.text) && !constants.has(item.text)));
          if (!deferred && bank(register) !== target) {
            warn(item, 'INOUT requires a writable ' + target + ' register.');
            continue;
          }
          if (writes.has(key)) warn(item, 'Duplicate INOUT register ' + key + '.');
          writes.add(key);
        }
        if (expected.kind === 'BUFFER') {
          const value = literal(item);
          if (value !== undefined && (value < 0 || value > 255)) warn(item, 'BUFFER byte must be in 0..255.');
        }
        check(item, scalar(expected.name === 'BYTE' ? 'INT' : expected.name), owner);
      }
      return;
    }
    const member = node.type === 'library_member';
    if (member || node.type === 'library_local') {
      const name = member ? node.childForFieldName('object')! : node;
      add(name, 'local');
      let value = values.get(name.text);
      if (!value) {
        if (!declared.has(name.text)) warn(name, 'Unknown library local ' + name.text + '.');
        return; // A different procedure may assign this local.
      }
      if (member) {
        const field = node.childForFieldName('name')!;
        const kind = value.type.fields.find(([key]) => key === field.text)?.[1];
        if (!kind) return warn(field, 'Unknown field ' + field.text + ' on ' + name.text + '.');
        value = { ...value, type: scalar(kind) };
      }
      if (value.type.kind === 'HANDLE' && value.owner !== owner) {
        warn(node, 'Handle ' + name.text + ' belongs to library ' + value.owner + '.');
      } else if (!compatible(value, expected, owner)) wrong();
      return;
    }
    if (expected.kind === 'STRUCT') {
      const fields = new Map(expected.fields);
      if (node.type !== 'library_struct') return wrong();
      for (const field of node.namedChildren) {
        if (!field || field.type !== 'library_field') continue;
        const key = field.childForFieldName('name')!;
        const kind = fields.get(key.text);
        if (!kind) return warn(key, 'Unknown or repeated field ' + key.text + ' on ' + expected.name + '.');
        fields.delete(key.text);
        check(field.childForFieldName('value')!, scalar(kind), owner);
      }
      if (fields.size) warn(node, 'Missing ' + expected.name + ' fields · ' + [...fields.keys()].join(', '));
      return;
    }
    if (expected.kind === 'HANDLE' || node.type === 'library_array' || node.type === 'library_struct') return wrong();
    const register = resolve(node.text);
    if (node.type === 'address' || register !== node.text) {
      if (bank(register) !== (isReal(expected.kind) ? 'R' : 'I')) return wrong();
      const value = values.get(slot(register));
      if (value && !compatible(value, expected, owner)) wrong();
    } else if (node.type === 'real') {
      if (!isReal(expected.kind)) return wrong();
      const x = Number(node.text);
      if (!Number.isFinite(expected.kind === 'REAL' ? Math.fround(x) : x)) wrong();
    } else if (expected.kind === 'BOOL' && node.type === 'integer' && Number(node.text) > 1) wrong();
  }

  for (const node of root.descendantsOfType('host_call')) {
    const ownerNode = node?.childForFieldName('library');
    const name = node?.childForFieldName('name');
    const dst = node?.parent?.childForFieldName('destination');
    if (!node || node.hasError || !ownerNode || !name || !dst) continue;
    const owner = ownerNode.text;
    add(ownerNode, 'library');
    if (!imported.has(owner)) {
      warn(ownerNode, 'Missing IMPORT LIBRARY ' + owner + '.');
      continue;
    }
    const lib = own(catalog, owner);
    if (!lib) continue;
    const fn = own(lib.functions, name.text);
    if (!fn) {
      warn(name, 'Unknown export ' + owner + '.' + name.text + '.');
      continue;
    }
    add(name, 'api', signature(owner, name.text, fn).label + ' · ' + source(lib), false, owner);
    const args = node.childrenForFieldName('argument');
    const types = inputs(fn);
    parameters.clear();
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (parent.type !== 'procedure') continue;
      for (const param of parent.childrenForFieldName('parameter')) if (param) parameters.add(param.text);
      break;
    }
    writes.clear();
    if (args.length !== types.length) {
      warn(name, 'Expected ' + types.length + ' arguments for ' + owner + '.' + name.text + '.');
    } else args.forEach((arg, i) => check(arg!, types[i], owner));
    const destination = resolve(dst.text);
    const key = slot(destination);
    if (writes.has(key)) warn(dst, 'INOUT register ' + key + ' overlaps the result destination.');
    const type = fn.result_type ?? integer;
    const real = isReal(type.kind);
    const local = dst.type === 'library_local';
    const record = type.kind === 'STRUCT' || type.kind === 'HANDLE';
    if ((record && !local) || !acceptsResult(destination, type.kind) ||
        (dst.type === 'address' && !bank(destination)) || (!parameters.has(dst.text) && constants.has(dst.text))) {
      warn(dst, 'A ' + type.kind + ' result requires ' +
        (record ? 'a $local.' : real ? 'an R register or $local.' : 'an I register.'));
    } else if (local || (real && bank(destination))) {
      const old = values.get(key);
      if (old && !compatible(old, type, owner)) warn(dst, 'Conflicting library types for ' + key + '.');
      if (local) add(dst, 'local', describe(type), !old);
      if (!old) values.set(key, { type, owner, start: dst.startIndex });
    }
  }
}

const assignment = /^\s*(?:IF\s[^:;]+:\s*)?(\$\w+|[IR]\[\d+\]|[a-zA-Z_]\w*)\s*=(?!=)\s*(.*)$/;
const imported = (analysis: Analysis, key: string) =>
  analysis.sites?.some(site => site.kind === 'library' && site.definition && site.name === key);

// A cursor can be inside an unfinished JSON string, before a tree exists.
// Mask quoted text before recognizing comments, argument separators or jobs.
export function plusPrefix(text: string) {
  let code = '', start = 0, quoted = false;
  for (let i = 0; i < text.length; i++) {
    if (quoted && text[i] === '\\') { i++; continue; }
    if (text[i] === '"') {
      code += quoted ? '""' : text.slice(start, i);
      quoted = !quoted;
      start = i + 1;
    } else if (!quoted && (text[i] === ';' || text.startsWith('//', i))) return;
  }
  return quoted ? { code, quoted: text.slice(start) } : { code: code + text.slice(start) };
}

function callContext(prefix: string, analysis: Analysis, catalog?: LibraryCatalog) {
  const match = /^(\w+)\s*\.\s*(\w+)\s*\((.*)$/.exec(assignment.exec(prefix)?.[2] ?? '');
  if (!match || !imported(analysis, match[1])) return;
  const fn = own(own(catalog, match[1])?.functions, match[2]);
  if (!fn) return;
  let depth = 0, activeParameter = 0, start = 0;
  for (let i = 0; i < match[3].length; i++) {
    const ch = match[3][i];
    if ('([{'.includes(ch)) depth++;
    if (')]}'.includes(ch) && --depth < 0) return;
    if (ch === ',' && !depth) { activeParameter++; start = i + 1; }
  }
  return { owner: match[1], name: match[2], fn, activeParameter, current: match[3].slice(start) };
}

export function librarySignature(prefix: string, analysis: Analysis, catalog?: LibraryCatalog) {
  const ctx = callContext(prefix, analysis, catalog);
  if (ctx) return { signatures: [signature(ctx.owner, ctx.name, ctx.fn)], activeSignature: 0, activeParameter: ctx.activeParameter };
}

function argumentsFor(fn: API, owner: string, analysis: Analysis, offset: number, snippets: boolean,
  dialect: Dialect, destination: string) {
  let i = 0;
  const next = { I: 1, R: 1 };
  function placeholder(text: string) {
    return snippets ? '$' + '{' + (++i) + ':' + text.replaceAll('$', '\\$') + '}' : text;
  }
  function argument(type: LibraryType): string {
    if (type.kind === 'STRING') return placeholder('""');
    if (type.kind === 'ENUM') return placeholder(JSON.stringify(type.fields[0][0]));
    if (type.kind === 'INOUT') {
      const key = isReal(type.name) ? 'R' : 'I';
      return '[' + Array.from({ length: type.length }, () => {
        if (slot(destination) === key + next[key]) next[key]++;
        const n = next[key]++;
        return placeholder(key + (dialect === 'rc4' ? n : '[' + n + ']'));
      }).join(', ') + ']';
    }
    if (type.kind === 'ARRAY' || type.kind === 'BUFFER') return '[' +
      Array.from({ length: type.length }, () => argument(scalar(type.name))).join(', ') + ']';
    if (type.kind === 'STRUCT') return '{' +
      type.fields.map(([key, kind]) => key + ': ' + argument(scalar(kind))).join(', ') + '}';
    if (type.kind === 'HANDLE') {
      for (const [key, value] of analysis.libraryValues ?? []) {
        if (value.start < offset && compatible(value, type, owner)) return placeholder(key);
      }
      return placeholder('$handle');
    }
    return placeholder(type.kind === 'BOOL' ? 'FALSE' : isReal(type.kind) ? '0.0' : '0');
  }
  return '(' + inputs(fn).map(argument).join(', ') + ')';
}

export function libraryCompletions(prefix: string, suffix: string, offset: number, analysis: Analysis,
  catalog: LibraryCatalog | undefined, snippets: boolean, dialect: Dialect, quoted?: string): CompletionItem[] | undefined {
  if (!catalog) return;
  const ctx = callContext(prefix, analysis, catalog);
  const type = ctx && inputs(ctx.fn)[ctx.activeParameter];
  if (ctx && type?.kind === 'ENUM' && /^\s*\w*$/.test(ctx.current) && /^\w*$/.test(quoted ?? '')) {
    return type.fields.map(([label, value]) => ({
      label, detail: type.name + ' = ' + value, kind: CompletionItemKind.EnumMember,
      insertText: quoted === undefined ? JSON.stringify(label) : label + (suffix.startsWith('"') ? '' : '"'),
    }));
  }
  if (quoted !== undefined) return [];
  if (/^\s*IMPORT\s+LIBRARY\s+\w*$/.test(prefix)) {
    return Object.entries(catalog).filter(([label]) => !imported(analysis, label))
      .map(([label, lib]) => ({ label, kind: CompletionItemKind.Module, detail: source(lib) }));
  }
  const match = assignment.exec(prefix);
  if (!match) return;
  const field = /^(\w+)\s*\.\s*(\w+)\s*\(.*?(\$\w+)\s*\.\s*\w*$/.exec(match[2]);
  if (field) {
    if (!imported(analysis, field[1]) || !own(own(catalog, field[1])?.functions, field[2])) return [];
    const record = analysis.libraryValues?.get(field[3]);
    if (!record || record.start >= offset) return [];
    return record.type.fields.map(([label, detail]) => ({ label, detail, kind: CompletionItemKind.Field }));
  }
  const expr = /^(?:(\w+)\s*\.\s*)?\w*$/.exec(match[2]);
  if (!expr) return;
  const destination = analysis.libraryAliases?.get(match[1]) ?? match[1];
  const results: CompletionItem[] = [];
  for (const [owner, lib] of Object.entries(catalog)) {
    if ((expr[1] && expr[1] !== owner) || !imported(analysis, owner)) continue;
    for (const [name, fn] of Object.entries(lib.functions)) {
      const kind = fn.result_type?.kind ?? 'INT';
      if (!acceptsResult(destination, kind)) continue;
      const label = expr[1] ? name : owner + '.' + name;
      results.push({ label, detail: signature(owner, name, fn).label + ' · ' + source(lib),
        kind: CompletionItemKind.Function,
        insertText: label + (/^\s*\(/.test(suffix) ? '' : argumentsFor(fn, owner, analysis, offset, snippets, dialect, destination)),
        insertTextFormat: snippets ? InsertTextFormat.Snippet : InsertTextFormat.PlainText });
    }
  }
  return results;
}
