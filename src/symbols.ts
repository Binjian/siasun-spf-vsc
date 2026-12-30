import type { Node } from 'web-tree-sitter';
import { LSPErrorCodes, Range, ResponseError, TextDocumentEdit, TextEdit, WorkspaceEdit } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import type { Analysis, Span } from './analysis';
import { maxLength } from './sections';

export interface Site extends Span {
  name: string;
  kind: 'point' | 'job' | 'alias' | 'constant' | 'procedure' | 'host' | 'parameter' | 'label'
    | 'library' | 'api' | 'local';
  definition: boolean;
  scope?: string;
  detail?: string;
}

export function siteAt(analysis: Analysis, offset: number) {
  return analysis.sites?.find(site => site.start <= offset && offset < site.end);
}

export function related(analysis: Analysis, target: Site) {
  return (analysis.sites ?? []).filter(s =>
    s.kind === target.kind && s.name === target.name && s.scope === target.scope);
}

// web-tree-sitter offsets refer to JS UTF-16 code units. Keep the address
// separate from any component selector and normalize only the lookup key.
function point(node: Node, start: number, definition: boolean): Site | undefined {
  const address = node.text.split('.', 1)[0].trimEnd();
  const match = /^(PR?)\s*(?:\[\s*(\d+)\s*\]|(\d+))$/.exec(address);
  if (!match) return;
  const name = match[1] + (match[2] ?? match[3]).replace(/^0+(?=\d)/, '');
  return { start, end: start + address.length, name, kind: 'point', definition };
}

const calls = ['call_statement', 'select_statement', 'interrupt_statement', 'callExp', 'paracallExp', 'irqOnExp'];
const points = ['var_p', 'var_pr', 'identifier', 'posLVar', 'posGVar', 'positionVarCoordScalar',
  'positionVarJointScalar', 'studPosition', 'fastenerPosition', 'gluePosition'];

export function indexNative(root: Node, base: number, result: Analysis) {
  const sites: Site[] = [];
  result.sites = sites;
  for (const node of root.descendantsOfType([...calls, ...points])) {
    if (!node) continue;
    if (calls.includes(node.type)) {
      const job = node.childForFieldName('program');
      if (job && job.type !== 'var_s') sites.push({
        start: base + job.startIndex, end: base + job.endIndex, kind: 'job', name: job.text, definition: false,
      });
      continue;
    }
    if (node.type === 'identifier') {
      const parent = node.parent;
      if (!parent || ['label_name', 'socket_statement'].includes(parent.type) ||
          parent.childForFieldName('program')?.id === node.id) continue;
    }
    const site = point(node, base + node.startIndex, false);
    if (site) sites.push(site);
    else if (node.type !== 'identifier') (result.indirect ??= new Set()).add(node.text.startsWith('PR') ? 'PR' : 'P');
  }
}

export function indexJob(root: Node, result: Analysis) {
  // Older exports allow opaque header and parameter text. Native editing is
  // still available for those files, but position edits require a parsed table.
  if (root.hasError) return;
  const complete = !!result.sites;
  const sites = result.sites ??= [];
  const definitions = new Map<string, number>();
  const used = new Set(sites.filter(s => s.kind === 'point').map(s => s.name));
  const axes = new Map<string, string>();
  const header = root.childForFieldName('header');
  const params = root.childForFieldName('parameters');
  // Job warnings must not block native label edits or dialect conversion.
  const warn = (span: Span, message: string) => {
    const warnings = result.jobIssues ??= [];
    if (warnings.length < 100) warnings.push({ start: span.start, end: span.end, kind: 'job', message });
  };
  for (const prop of header?.descendantsOfType('property') ?? []) {
    const key = prop?.childForFieldName('key')?.text;
    if (!prop || (key !== 'AXISNUM' && key !== 'EXTAXISNUM')) continue;
    const value = prop.childForFieldName('value')?.text.trim() ?? '';
    if (!/^\d+$/.test(value) || (key === 'AXISNUM' && /^0+$/.test(value))) {
      warn({ start: prop.startIndex, end: prop.endIndex }, 'Invalid ' + key + '.');
    } else axes.set(key, value.replace(/^0+(?=\d)/, ''));
  }
  for (const record of params?.namedChildren ?? []) {
    const address = record?.childForFieldName('address');
    if (!record || !address) continue;
    const site = point(address, address.startIndex, true);
    if (!site) continue;
    site.detail = record.text.slice(0, 300);
    sites.push(site);
    definitions.set(site.name, (definitions.get(site.name) ?? 0) + 1);
    for (const [key, count] of axes) {
      const vector = record.childForFieldName(key === 'AXISNUM' ? 'coordinates' : 'external_axes');
      const actual = vector?.text.trim().split(/\s+/).length ?? 0;
      if (String(actual) !== count) warn(site, 'Expected ' + count + ' values for ' + key + ', found ' + actual + '.');
    }
    const frames = record.childForFieldName('frames');
    if (frames && !/^TF\s*\[\s*\d+\s*\]\s+UF\s*\[\s*\d+\s*\]$/.test(frames.text.trim())) {
      warn(site, 'Expected a TF[n] UF[n] frame pair.');
    }
  }
  if (!complete) return;
  for (const site of sites) {
    if (site.kind !== 'point') continue;
    const bank = site.name.startsWith('PR') ? 'PR' : 'P';
    if (site.definition) {
      if (definitions.get(site.name)! > 1) warn(site, 'Duplicate taught position ' + site.name + '.');
      else if (!used.has(site.name) && !result.indirect?.has(bank)) warn(site, 'Unused taught position ' + site.name + '.');
    } else if (bank === 'P' && !definitions.has(site.name)) {
      warn(site, 'No taught position for ' + site.name + ' in this job.');
    }
  }
}

function fail(message: string): never {
  throw new ResponseError(LSPErrorCodes.RequestFailed, message);
}

export function pointSlot(doc: TextDocument, site: Site) {
  const full = doc.getText(Range.create(doc.positionAt(site.start), doc.positionAt(site.end)));
  const digits = /\d+/.exec(full)!;
  const start = site.start + digits.index;
  return { range: Range.create(doc.positionAt(start), doc.positionAt(start + digits[0].length)), placeholder: digits[0] };
}

export function canRenamePoint(result: Analysis, site: Site) {
  const bank = site.name.startsWith('PR') ? 'PR' : 'P';
  return !result.issues.some(i => i.kind === 'syntax' || i.kind === 'limit') &&
    !result.indirect?.has(bank) && related(result, site).filter(s => s.definition).length === 1;
}

export function renamePoint(doc: TextDocument, result: Analysis, target: Site, name: string,
  validate: (text: string) => Analysis, versioned: boolean): WorkspaceEdit | null {
  if (!canRenamePoint(result, target)) fail('Renaming requires one definition and no indirect addresses in this bank.');
  const bank = target.name.startsWith('PR') ? 'PR' : 'P';
  const match = /^(?:(PR?)(?:\[(\d+)\]|(\d+))|(\d+))$/.exec(name);
  if (!match || (match[1] && match[1] !== bank)) fail('Enter an index in the same position bank.');
  const digits = (match[2] ?? match[3] ?? match[4]).replace(/^0+(?=\d)/, '');
  const key = bank + digits;
  if (target.name === key) return null;
  const before = result.sites!;
  if (before.some(s => s.kind === 'point' && s.name === key)) fail('Position is already defined or referenced.');
  let size = doc.getText().length;
  const edits = related(result, target).map(site => {
    const { range, placeholder } = pointSlot(doc, site);
    size += digits.length - placeholder.length;
    if (size > maxLength) fail('Rename exceeds the analysis size limit.');
    return TextEdit.replace(range, digits);
  });
  const after = validate(TextDocument.applyEdits(doc, edits)).sites;
  if (!after || after.length !== before.length || after.some((s, i) =>
    s.kind !== before[i].kind || s.definition !== before[i].definition ||
    s.name !== (s.kind === 'point' && before[i].name === target.name ? key : before[i].name))) {
    fail('The rename would change the job structure.');
  }
  return versioned ? { documentChanges: [TextDocumentEdit.create({ uri: doc.uri, version: doc.version }, edits)] }
    : { changes: { [doc.uri]: edits } };
}
