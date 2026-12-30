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
type Result = { diagnostics: Finding[] } | { main: string; jobs: Record<string, string>; scratch: number[] }
  | { error: string; line?: number; column?: number };

// Launch only the bundled script, in isolated mode. No user-authored text
// or project paths enter the command line or Python module search path.
export function runEditorTool(python: string, request: Request): Promise<Result> {
  if (request.source.length > maxLength) return Promise.reject(new Error('Program exceeds the analysis size limit.'));
  const executable = python || (process.platform === 'win32' ? 'python' : 'python3');
  return new Promise((resolve, reject) => {
    const script = path.resolve(__dirname, '../scripts/editor_tools.py');
    const child = execFile(executable, ['-I', '-X', 'utf8', script],
      { cwd: __dirname, encoding: 'utf8', timeout: 15000, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
      (error, stdout) => {
        if (error) return reject(new Error('Could not run the local SPF tools. Check siasunSpf.pythonPath and the installed parser.'));
        try { resolve(JSON.parse(stdout)); }
        catch { reject(new Error('Invalid response from the local SPF tools.')); }
      });
    child.stdin?.on('error', () => { /* execFile reports process startup and exit errors. */ });
    child.stdin?.end(JSON.stringify(request));
  });
}
