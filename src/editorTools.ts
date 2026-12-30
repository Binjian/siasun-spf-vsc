import { execFile } from 'node:child_process';
import * as path from 'node:path';
import type { Dialect } from './catalog';
import { maxLength } from './sections';

interface Request {
  mode: 'check' | 'compile';
  source: string;
  dialect: Dialect;
  profile?: object;
  scratch?: number[];
}
interface Finding {
  start: number;
  end: number;
  code: string;
  message: string;
  severity: string;
}
export interface HostRequest extends Omit<Request, 'mode'> {
  mode: 'inspect-hosts' | 'run-hosts';
  allow?: string[];
}
export interface LibraryType {
  kind: string;
  name: string;
  fields: [string, string][];
  length: number;
}
export interface LibraryAPI {
  parameters: string[];
  input_types: LibraryType[];
  result_type: LibraryType | null;
}
export type LibraryCatalog = Record<string, {
  language: string;
  link: 'static' | 'dynamic';
  functions: Record<string, LibraryAPI>;
}>;
export interface LibraryRequest extends Omit<HostRequest, 'mode'> {
  mode: 'inspect-sdk' | 'inspect-libraries' | 'run-libraries' | 'check-libraries';
  manifest?: string;
  link?: 'static' | 'dynamic';
  libraries?: LibraryCatalog;
  fingerprint?: string;
}
export interface LibraryReport {
  hashes?: Record<string, string>;
  libraries?: LibraryCatalog;
  imports?: string[];
  files?: string[];
  fingerprint?: string;
  error?: string;
  line?: number;
  column?: number;
  registers?: Record<string, number>;
  steps?: number;
  trace?: {
    name: string; line: number; destination: string; arguments: unknown[]; result: unknown;
    inout?: Record<string, number[]>;
  }[];
}
interface HostCall {
  name: string;
  line: number;
  job: string;
  destination: string;
  arguments: (string | number)[];
}
export interface HostReport {
  functions: { name: string; language: string; parameters: string[]; line: number }[];
  calls: HostCall[];
  scratch_used: number[];
  registers?: Record<string, number>;
  steps?: number;
  event_count?: number;
  trace?: (HostCall & { language: string; arguments: number[]; result: number })[];
}
type ToolError = { error: string; line?: number; column?: number };
type Result = { diagnostics: Finding[] } | { main: string; jobs: Record<string, string>; scratch: number[] }
  | ToolError;

interface LeanReport {
  status: string;
  matched: boolean;
  reason: string;
  states_checked?: number;
  vm_registers?: Record<string, number>;
  lean_registers?: Record<string, number>;
  counterexample?: {
    differences: Record<string, { vm: number | null; lean: number | null }>;
    assertions: string[];
  };
}

function leanError(report: LeanReport, fallback: string) {
  const reason = typeof report.reason === 'string' && report.reason ? report.reason : fallback;
  const details = ['Lean check failed. ' + reason.slice(0, 500)];
  const example = report.counterexample;
  if (example?.differences) {
    for (const [name, values] of Object.entries(example.differences).slice(0, 3)) {
      if (/^[IB](?:\d+|\[\d+\])$/.test(name) && values &&
          [values.vm, values.lean].every(v => v === null || Number.isSafeInteger(v))) {
        details.push(name + ' had VM ' + (values.vm ?? 'unset') + ' and Lean ' + (values.lean ?? 'unset') + '.');
      }
    }
    const assertion = example.assertions?.[0];
    if (typeof assertion === 'string' && /^%assert [IB](?:\d+|\[\d+\]) == -?\d+$/.test(assertion)) {
      details.push('Review this regression check in Jupyter. ' + assertion);
    }
  }
  return new Error(details.join(' ').slice(0, 1000));
}

// The editor requests one standalone run. A missing or inconsistent reply must
// never produce an applicable preview when the user requires Lean.
export function leanSummary(report?: LeanReport): string {
  if (report?.matched === false) throw leanError(report, 'The proposal could not be verified.');
  const states = report?.states_checked;
  const vm = report?.vm_registers;
  const lean = report?.lean_registers;
  if (report?.matched !== true || report.status !== 'matched' || typeof report.reason !== 'string' ||
      report.counterexample ||
      !states || !Number.isSafeInteger(states) || states < 1 ||
      !vm || typeof vm !== 'object' || Array.isArray(vm) ||
      !lean || typeof lean !== 'object' || Array.isArray(lean) ||
      Object.keys(vm).length !== Object.keys(lean).length ||
      Object.entries(vm).some(([name, value]) => !/^[IB](?:\d+|\[\d+\])$/.test(name) ||
        !Number.isSafeInteger(value) || value !== lean[name])) {
    throw new Error('Missing or inconsistent Lean evidence. Check the installed siasun-spf-guidance version.');
  }
  return 'Lean matched proposal · ' + states + (states === 1 ? ' state' : ' states');
}

// Use only fixed entry points. Project paths, prompts and source never
// enter the command line or Python module search path.
function runPython<T>(python: string, request: object, guidance: boolean, signal?: AbortSignal,
  timeout = guidance ? 180000 : 15000, script: 'editor_tools.py' | 'library_tools.py' = 'editor_tools.py'): Promise<T> {
  const executable = python || (process.platform === 'win32' ? 'python' : 'python3');
  return new Promise((resolve, reject) => {
    const entry = guidance ? ['-m', 'siasun_spf_guidance'] : [path.resolve(__dirname, '../scripts', script)];
    const child = execFile(executable, ['-I', '-X', 'utf8', ...entry],
      { cwd: __dirname, encoding: 'utf8', timeout,
        maxBuffer: 8 * 1024 * 1024, windowsHide: true, signal },
      (error, stdout) => {
        if (error?.killed) return reject(new Error('The local SPF process stopped or timed out.'));
        let result;
        try { result = JSON.parse(stdout); }
        catch {
          const dependency = guidance ? 'siasun-spf-guidance' : 'tree-sitter-siasun';
          return reject(new Error('Check siasunSpf.pythonPath and the installation of ' + dependency + '.'));
        }
        // The guidance CLI returns structured diagnostics even on failure.
        if (guidance && typeof result?.error === 'string') {
          return reject(result.lean ? leanError(result.lean, result.error) : new Error(result.error.slice(0, 1000)));
        }
        if (error || !result || typeof result !== 'object' || Array.isArray(result)) {
          return reject(new Error('Invalid response from the local SPF tools.'));
        }
        resolve(result);
      });
    child.stdin?.on('error', () => { /* execFile reports process startup and exit errors. */ });
    child.stdin?.end(JSON.stringify(request));
  });
}

export function runEditorTool(python: string, request: Request): Promise<Result> {
  if (request.source.length > maxLength) return Promise.reject(new Error('Program exceeds the analysis size limit.'));
  return runPython(python, request, false);
}

export function runHostTool(python: string, request: HostRequest, signal?: AbortSignal): Promise<HostReport | ToolError> {
  if (request.source.length > maxLength) return Promise.reject(new Error('Program exceeds the analysis size limit.'));
  return runPython(python, request, false, signal, request.mode === 'run-hosts' ? 180000 : 15000);
}

export function runLibraryTool(python: string, request: LibraryRequest, signal?: AbortSignal): Promise<LibraryReport> {
  if (request.source.length > maxLength) return Promise.reject(new Error('Program exceeds the analysis size limit.'));
  return runPython(python, request, false, signal, request.mode === 'check-libraries' ? 15000 : 180000, 'library_tools.py');
}

export async function runGuidanceTool(python: string, request: object, signal: AbortSignal) {
  const result = await runPython<{ source: string; jobs: Record<string, string>; lean?: LeanReport }>(
    python, request, true, signal);
  if (typeof result.source !== 'string' || !result.source.trim() || result.source.length > maxLength ||
      !result.jobs || typeof result.jobs !== 'object' || Array.isArray(result.jobs)) {
    throw new Error('Incomplete response from siasun-spf-guidance.');
  }
  return result;
}
