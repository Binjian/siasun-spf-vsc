import type { Node } from 'web-tree-sitter';
import type { Analysis, Span } from './analysis';
import type { Entry } from './catalog';
import type { Site } from './symbols';
import type { LibraryCatalog } from './editorTools';
import { indexLibraries } from './libraryLanguage';

export const plusId = 'siasun-spf-plus';

// The grammar owns the boundaries. Never load a guest interpreter, compiler
// or project configuration to provide language features.
export interface HostBlock extends Span {
  name: string;
  language: string;
  parameters: { name: string; label: string }[];
  signature: string;
}

export const guestKeywords: Record<string, string[]> = {
  PYTHON: ['return', 'if', 'else', 'elif', 'for', 'in', 'while', 'def', 'range', 'int'],
  RUST: ['let', 'mut', 'if', 'else', 'match', 'for', 'in', 'while', 'return', 'i32'],
  C: ['int', 'const', 'if', 'else', 'for', 'while', 'return', 'sizeof'],
  CPP: ['int', 'auto', 'constexpr', 'const', 'if', 'else', 'for', 'while', 'return', 'static_cast'],
};

const hosts = Object.keys(guestKeywords).map(language => {
  const body = language === 'PYTHON' ? 'return $2 * 2' : language === 'RUST' ? '$2 * 2' : 'return $2 * 2;';
  return {
    label: 'HOST ' + language,
    description: 'Define an offline ' + language + ' function. Indent the body and put ENDHOST in column 1.',
    snippet: 'HOST ' + language + ' ${1:twice}(${2:x}: INT) -> INT\n\t' + body + '\nENDHOST',
  };
});

export const plusCatalog: Entry[] = [
  ...hosts,
  { label: 'IMPORT LIBRARY', description: 'Import a manifest library for an offline SPF+ program.',
    snippet: 'IMPORT LIBRARY ${1:geometry}' },
  { label: 'ALIAS', description: 'Name a direct controller address.', snippet: 'ALIAS ${1:count} = ${2:I[1]}' },
  { label: 'CONST', description: 'Declare an integer constant.', snippet: 'CONST ${1:BATCH} = ${2:10}' },
  { label: 'PROC', description: 'Generate a separate job for a reusable procedure.',
    snippet: 'PROC ${1:bump}(${2:counter})\n\t$2 += 1\nENDPROC' },
  { label: 'CALL', description: 'Call a procedure or a declared external job.', snippet: 'CALL ${1:bump}(${2:I[1]})' },
  { label: 'IF', description: 'Branch on a Boolean expression.', snippet: 'IF ${1:I[1] > 0}\n\t${2:I[1] -= 1}\nENDIF' },
  { label: 'FOR', description: 'Use an inclusive counter and a nonzero step.',
    snippet: 'FOR ${1:I[1]} = ${2:1} TO ${3:10} STEP ${4:1}\n\t${5:I[2] += 1}\nENDFOR' },
  { label: 'WHILE', description: 'Test before every iteration.', snippet: 'WHILE ${1:I[1] > 0}\n\t${2:I[1] -= 1}\nENDWHILE' },
  { label: 'REPEAT', description: 'Snapshot the count in a reserved scratch register.',
    snippet: 'REPEAT ${1:3}\n\t${2:I[1] += 1}\nENDREPEAT' },
  { label: 'BREAK', description: 'Exit the innermost loop.', snippet: 'BREAK' },
  { label: 'CONTINUE', description: 'Advance the innermost loop.', snippet: 'CONTINUE' },
  { label: 'RETURN', description: 'Return from a procedure.', snippet: 'RETURN' },
  { label: 'LABEL', description: 'Define a job-local label.', snippet: 'LABEL "${1:again}"' },
  { label: 'GOTO', description: 'Jump to a job-local label.', snippet: 'GOTO "${1:again}"' },
  { label: 'OUT', description: 'Write a digital output.', snippet: 'OUT ${1:DO[1]} = ${2:OFF}' },
  { label: 'WAIT', description: 'Wait for a digital input.', snippet: 'WAIT ${1:DI[1]} = ${2:ON} T=${3:500}' },
  { label: 'DELAY', description: 'Delay for the specified duration.', snippet: 'DELAY T=${1:10}' },
  ...['MOVJ', 'MOVL'].map(label => ({ label, description: 'Move to a position using explicit speed, acceleration and blend.',
    snippet: label + ' ${1:P[1]} V=${2:20} ACC=${3:50} CNT=${4:0}' })),
];

const reserved = new Set([
  ...plusCatalog.map(({ label }) => label.split(' ')[0]),
  'ENDPROC', 'ELSE', 'ELSEIF', 'ENDIF', 'ENDWHILE', 'TO', 'STEP', 'ENDFOR', 'ENDREPEAT',
  'ON', 'OFF', 'TRUE', 'FALSE', 'NOT', 'AND', 'OR', 'ENDHOST', 'LIBRARY',
]);

function ambiguous(name: string) {
  return reserved.has(name) || /^(?:I|B|R|PR?)\d+$/.test(name);
}

const integerRegister = /^I(?:\d|\[)/;

// Index identifiers from the SPF+ grammar, keeping procedure parameters
// and labels local to their owner. Bare CALL names may name external jobs.
export function indexPlus(root: Node, result: Analysis, profileNames: ReadonlySet<string>, text: string,
  catalog?: LibraryCatalog) {
  const sites: Site[] = [];
  result.sites = sites;
  const definitions = new Map<string, Site>();
  const declarations = new Set<number>();
  const details = new Map<number, string>();
  const warn = (node: Node, message: string) => {
    if (result.issues.length < 100) result.issues.push({
      kind: 'symbol', start: node.startIndex, end: node.endIndex, message,
    });
  };
  const declare = (node: Node, kind: Site['kind'], scope?: string, signature?: string) => {
    const name = node.text;
    const key = (scope ?? '') + ':' + name;
    const parent = node.parent!;
    const detail = signature ?? details.get(parent.id) ?? parent.text.slice(0, 200).split('\n', 1)[0].trim();
    details.set(parent.id, detail);
    const site = { start: node.startIndex, end: node.endIndex, name, kind, scope, definition: true, detail };
    if (definitions.has(key)) warn(node, 'Duplicate ' + kind + ' ' + name + '.');
    definitions.set(key, site);
    declarations.add(node.startIndex);
    sites.push(site);
  };
  const procs = new Map<string, number>();
  const functions = new Map<string, HostBlock>();
  const nonIntegerAliases = new Set<string>();
  result.hosts = [];
  for (const item of root.namedChildren) {
    if (!item) continue;
    const name = item.childForFieldName('name');
    if (name && item.type === 'library_import' && !item.hasError) {
      if (ambiguous(name.text) || profileNames.has(name.text)) warn(name, 'Ambiguous library name ' + name.text + '.');
      if (catalog && !Object.hasOwn(catalog, name.text)) warn(name, 'Unknown library ' + name.text + '.');
      declare(name, 'library');
    }
    if (name && item.type === 'host_block' && !item.hasError) {
      const language = item.childForFieldName('language')!.text;
      const body = item.childForFieldName('body')!;
      const seen = new Set<string>();
      const parameters: HostBlock['parameters'] = [];
      if (ambiguous(name.text) || profileNames.has(name.text)) warn(name, 'Ambiguous HOST name ' + name.text + '.');
      for (const param of item.childrenForFieldName('parameter')) {
        const id = param!.childForFieldName('name')!;
        if (seen.has(id.text) || ambiguous(id.text)) warn(id, 'Duplicate or ambiguous HOST parameter ' + id.text + '.');
        seen.add(id.text);
        parameters.push({ name: id.text, label: param!.text });
      }
      const signature = text.slice(item.startIndex, item.childForFieldName('result')!.endIndex);
      const host = { start: body.startIndex, end: body.endIndex, name: name.text, signature,
        language: language === 'C++' ? 'CPP' : language, parameters };
      declare(name, 'host', undefined, signature);
      functions.set(name.text, host);
      result.hosts.push(host);
      if (!root.hasError) result.ignored.push({ start: host.start, end: host.end });
    }
    if (name && item.type === 'label') declare(name, 'label');
    if (name && (item.type === 'alias' || item.type === 'constant' || item.type === 'procedure')) {
      declare(name, item.type);
      if (item.type === 'alias' && !integerRegister.test(item.childForFieldName('address')?.text ?? '')) {
        nonIntegerAliases.add(name.text);
      }
      if (item.type === 'procedure') {
        const params = item.childrenForFieldName('parameter');
        procs.set(name.text, params.length);
        for (const param of params) if (param) declare(param, 'parameter', name.text);
      }
    }
  }
  indexLibraries(root, result, catalog, warn);
  if (root.hasError) {
    // While typing the first guest line there may be no host_body token yet.
    // Keep SPF+ suggestions and external job lookups out of these drafts too.
    let start: number | undefined;
    for (const match of text.matchAll(/^[ \t]*HOST[ \t]+(?:PYTHON|RUST|CPP|C\+\+|C)[ \t]+[^\r\n]*\r?\n|^ENDHOST\b/gm)) {
      if (match[0] === 'ENDHOST') {
        if (start !== undefined) result.ignored.push({ start, end: match.index! });
        start = undefined;
      } else start ??= match.index! + match[0].length;
    }
    if (start !== undefined) result.ignored.push({ start, end: text.length + 1 });
    return;
  }
  for (const item of root.namedChildren) {
    if (!item || item.type === 'host_block') continue;
    const scope = item.type === 'procedure' ? item.childForFieldName('name')?.text : undefined;
    const stack = [item];
    while (stack.length) {
      const node = stack.pop()!;
      if (node.type === 'comment') {
        result.ignored.push({ start: node.startIndex, end: node.endIndex });
      } else if (scope && node.type === 'label_name' && node.parent?.type === 'label') {
        declare(node, 'label', scope);
      } else if (node.type === 'return_statement' && !scope) {
        warn(node, 'RETURN requires a procedure.');
      } else if (node.type === 'break_statement' || node.type === 'continue_statement') {
        let parent = node.parent;
        while (parent && !parent.type.endsWith('_loop')) parent = parent.parent;
        if (!parent) warn(node, node.text + ' requires a loop.');
      } else if (node.type === 'host_call' && !node.childForFieldName('library')) {
        const name = node.childForFieldName('name')!;
        const host = functions.get(name.text);
        if (host && node.childrenForFieldName('argument').length !== host.parameters.length) {
          warn(name, 'Expected ' + host.parameters.length + ' arguments for HOST ' + name.text + '.');
        }
        const destination = node.parent!.childForFieldName('destination')!;
        const local = (ref: Node) => scope && definitions.has(scope + ':' + ref.text);
        const wrongBank = (ref: Node) => ref.type === 'address' ? !integerRegister.test(ref.text)
          : !local(ref) && nonIntegerAliases.has(ref.text);
        if (wrongBank(destination) || (!local(destination) && definitions.get(':' + destination.text)?.kind === 'constant')) {
          warn(destination, 'A HOST result requires an I register.');
        }
        for (const ref of node.descendantsOfType(['address', 'identifier', 'binary', 'unary'])) {
          if (!ref || ref.id === name.id) continue;
          const op = ref.childForFieldName('operator');
          if (op && !['+', '-', '*'].includes(op.text)) warn(op, 'HOST arguments require integer arithmetic.');
          if ((ref.type === 'address' || ref.type === 'identifier') && wrongBank(ref)) {
            warn(ref, 'HOST arguments require integer values or I registers.');
          }
        }
      } else if (node.type === 'call') {
        const name = node.childForFieldName('name')!;
        const count = procs.get(name.text);
        if (count !== undefined && node.childrenForFieldName('argument').length !== count) {
          warn(name, 'Expected ' + count + ' arguments for ' + name.text + '.');
        }
      }
      for (const child of node.namedChildren) if (child) stack.push(child);
    }
    for (const node of item.descendantsOfType(['identifier', 'label_name', 'filename'])) {
      if (!node || declarations.has(node.startIndex)) continue;
      const name = node.text;
      const parent = node.parent;
      if ((parent?.type === 'host_call' && parent.childForFieldName('library') &&
          (parent.childForFieldName('name')?.id === node.id || parent.childForFieldName('library')?.id === node.id))
        || (parent?.type === 'library_field' && parent.childForFieldName('name')?.id === node.id)
        || parent?.type === 'library_member') continue;
      const call = parent?.type === 'call' && parent.childForFieldName('name')?.id === node.id;
      const hostCall = parent?.type === 'host_call' && parent.childForFieldName('name')?.id === node.id;
      const local = !call && !hostCall && scope ? definitions.get(scope + ':' + name) : undefined;
      const global = !scope || node.type !== 'label_name' ? definitions.get(':' + name) : undefined;
      const symbol = local ?? global;
      const span = { name, start: node.startIndex, end: node.endIndex, definition: false };
      if (symbol?.kind === 'library') warn(node, 'Expected a qualified library function such as ' + name + '.function(...).');
      else if (hostCall && symbol?.kind !== 'host') warn(node, 'Unknown HOST function ' + name + '.');
      else if (symbol?.kind === 'host' && !hostCall) warn(node, 'Assign the result of ' + name + '(...) to an I register.');
      else if (call && !symbol) sites.push({ ...span, kind: 'job' });
      else if (!symbol && node.type === 'identifier' && profileNames.has(name)) {
        sites.push({ ...span, kind: 'alias', detail: 'Controller profile alias · ' + name });
      }
      else if (!symbol || call !== (symbol.kind === 'procedure')) warn(node, 'Unknown SPF+ name ' + name + '.');
      else sites.push({ ...span, kind: symbol.kind, scope: symbol.scope });
    }
  }
}
