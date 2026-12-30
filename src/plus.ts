import type { Node } from 'web-tree-sitter';
import type { Analysis } from './analysis';
import type { Entry } from './catalog';
import type { Site } from './symbols';

export const plusId = 'siasun-spf-plus';

export const plusCatalog: Entry[] = [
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

// Index identifiers from the SPF+ grammar, keeping procedure parameters
// and labels local to their owner. Bare CALL names may name external jobs.
export function indexPlus(root: Node, result: Analysis, profileNames: ReadonlySet<string>) {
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
  const declare = (node: Node, kind: Site['kind'], scope?: string) => {
    const name = node.text;
    const key = (scope ?? '') + ':' + name;
    const parent = node.parent!;
    const detail = details.get(parent.id) ?? parent.text.slice(0, 200).split('\n', 1)[0].trim();
    details.set(parent.id, detail);
    const site = { start: node.startIndex, end: node.endIndex, name, kind, scope, definition: true, detail };
    if (definitions.has(key)) warn(node, 'Duplicate ' + kind + ' ' + name + '.');
    definitions.set(key, site);
    declarations.add(node.startIndex);
    sites.push(site);
  };
  const procs = new Map<string, number>();
  for (const item of root.namedChildren) {
    if (!item) continue;
    const name = item.childForFieldName('name');
    if (name && item.type === 'label') declare(name, 'label');
    if (name && (item.type === 'alias' || item.type === 'constant' || item.type === 'procedure')) {
      declare(name, item.type);
      if (item.type === 'procedure') {
        const params = item.childrenForFieldName('parameter');
        procs.set(name.text, params.length);
        for (const param of params) if (param) declare(param, 'parameter', name.text);
      }
    }
  }
  if (root.hasError) return;
  for (const item of root.namedChildren) {
    if (!item) continue;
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
      const call = parent?.type === 'call' && parent.childForFieldName('name')?.id === node.id;
      const local = !call && scope ? definitions.get(scope + ':' + name) : undefined;
      const global = !scope || node.type !== 'label_name' ? definitions.get(':' + name) : undefined;
      const symbol = local ?? global;
      const span = { name, start: node.startIndex, end: node.endIndex, definition: false };
      if (call && !symbol) sites.push({ ...span, kind: 'job' });
      else if (!symbol && node.type === 'identifier' && profileNames.has(name)) {
        sites.push({ ...span, kind: 'alias', detail: 'Controller profile alias · ' + name });
      }
      else if (!symbol || call !== (symbol.kind === 'procedure')) warn(node, 'Unknown SPF+ name ' + name + '.');
      else sites.push({ ...span, kind: symbol.kind, scope: symbol.scope });
    }
  }
}
