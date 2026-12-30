import { spawn } from 'node:child_process';
import type { Dialect } from './catalog';

export interface Permissions {
  hosts?: string[];
  manifest?: string;
  link?: 'static' | 'dynamic';
  libraries?: string[];
}
export type KernelOutput = { data: Record<string, unknown> } |
  { ename: string; evalue: string; traceback: string[] } | { name: string; text: string };
export interface Result {
  status: 'ok' | 'error';
  count: number;
  outputs: KernelOutput[];
}
interface Replies {
  discover: { kernels: { name: string; dialect: Dialect; registered: boolean }[] };
  install: Replies['discover'];
  start: unknown;
  execute: Result;
  complete: { matches: string[]; start: number; end: number };
  inspect: { text: string };
  interrupt: unknown;
  shutdown: unknown;
}
type Pending = {
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

const setup = 'Check siasunSpf.pythonPath and install siasun-spf-jupyter with VS Code bridge support.';
const maxBytes = 16 * 1024 * 1024;

// One isolated Python bridge per notebook. Only stdin carries source and permissions.
// Correlation IDs allow an interrupt to overtake a running execution.
export class Kernel {
  private readonly child;
  private readonly pending = new Map<number, Pending>();
  private readonly exited: Promise<void>;
  private closed = false;
  private serial = 0;

  constructor(python: string) {
    const executable = python || (process.platform === 'win32' ? 'python' : 'python3');
    const child = this.child = spawn(executable, ['-I', '-B', '-X', 'utf8', '-m', 'siasun_spf_jupyter.vscode'],
      { cwd: __dirname, windowsHide: true, stdio: 'pipe' });
    this.exited = new Promise(resolve => child.once('close', () => {
      this.fail(setup);
      resolve();
    }));
    child.once('error', () => this.fail(setup));
    child.stdin.once('error', () => this.fail(setup));
    child.stderr.resume(); // Never include local paths or Python diagnostics in saved cell output.
    child.stdout.setEncoding('utf8');
    let buffer = '';
    child.stdout.on('data', (chunk: string) => {
      buffer += chunk;
      if (Buffer.byteLength(buffer) > maxBytes) return this.fail('SPF notebook output exceeds 16 MiB.');
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        try {
          const reply = JSON.parse(buffer.slice(0, end));
          buffer = buffer.slice(end + 1);
          const request = this.pending.get(reply.id);
          if (!request || typeof reply.ok !== 'boolean') throw new Error();
          clearTimeout(request.timer);
          this.pending.delete(reply.id);
          if (reply.ok) request.resolve(reply);
          else request.reject(new Error(reply.error || 'SPF kernel request failed.'));
        } catch {
          return this.fail('Invalid SPF notebook bridge response.');
        }
      }
    });
  }

  private fail(message: string) {
    for (const request of this.pending.values()) {
      clearTimeout(request.timer);
      request.reject(new Error(message));
    }
    this.pending.clear();
    if (!this.closed) {
      this.closed = true;
      this.child.stdin.end();
      this.terminateIfStuck();
    }
  }

  private terminateIfStuck() {
    const timer = setTimeout(() => this.child.kill(), 8000);
    timer.unref();
    void this.exited.then(() => clearTimeout(timer));
  }

  get stopped() { return this.closed; }
  get busy() { return this.pending.size > 0; }

  request<K extends keyof Replies>(op: K, args: object = {}): Promise<Replies[K]> {
    if (this.closed) return Promise.reject(new Error('SPF kernel stopped. Restart the notebook.'));
    const id = ++this.serial;
    const line = JSON.stringify({ ...args, id, op }) + '\n';
    if (Buffer.byteLength(line) > maxBytes) return Promise.reject(new Error('SPF notebook input exceeds 16 MiB.'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.fail('SPF kernel timed out. Restart the notebook.'),
        op === 'execute' ? 300000 : 60000);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(line);
    });
  }

  async dispose() {
    if (!this.closed) {
      if (this.busy) void this.request('interrupt').catch(() => {});
      void this.request('shutdown').catch(() => {});
      this.closed = true;
      this.child.stdin.end();
      this.terminateIfStuck();
    }
    await this.exited;
  }
}

export function savedDialect(metadata: Record<string, any>): Dialect | undefined {
  const { kernelspec, language_info } = metadata.metadata ?? {};
  const match = /^siasun-spf-(rc[45])$/.exec(kernelspec?.name ?? '');
  if (match) return match[1] as Dialect;
  if (!kernelspec?.name && language_info?.name === 'spf' &&
      (language_info.version === 'rc4' || language_info.version === 'rc5')) return language_info.version;
}

export async function listKernels(python: string, install = false) {
  const kernel = new Kernel(python);
  try {
    return (await kernel.request(install ? 'install' : 'discover')).kernels;
  } finally {
    await kernel.dispose();
  }
}
