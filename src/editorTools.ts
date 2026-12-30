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

// Use only fixed entry points. Project paths, prompts and source never
// enter the command line or Python module search path.
function runPython<T>(python: string, request: object, guidance: boolean, signal?: AbortSignal,
  timeout = guidance ? 180000 : 15000): Promise<T> {
  const executable = python || (process.platform === 'win32' ? 'python' : 'python3');
  return new Promise((resolve, reject) => {
    const entry = guidance ? ['-m', 'siasun_spf_guidance'] : [path.resolve(__dirname, '../scripts/editor_tools.py')];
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
        if (guidance && typeof result?.error === 'string') return reject(new Error(result.error.slice(0, 1000)));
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

export async function runGuidanceTool(python: string, request: object, signal: AbortSignal) {
  const result = await runPython<{ source: string; jobs: Record<string, string> }>(python, request, true, signal);
  if (typeof result.source !== 'string' || !result.source.trim() || result.source.length > maxLength ||
      !result.jobs || typeof result.jobs !== 'object' || Array.isArray(result.jobs)) {
    throw new Error('Incomplete response from siasun-spf-guidance.');
  }
  return result;
}
