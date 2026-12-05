/** Pluggable bash backends. LocalDirSandbox scopes commands to a seat directory; a ModalSandbox can drop in later. */
import { spawn } from 'node:child_process';
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';

export interface ExecResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface BashBackend {
  exec(command: string, timeoutMs: number): Promise<ExecResult>;
  appendFile(relPath: string, content: string): Promise<void>;
  writeFile(relPath: string, content: string): Promise<void>;
  close(): Promise<void>;
}

/** Only these variables reach agent commands; API keys and everything else are dropped. */
const ENV_ALLOWLIST = ['PATH', 'LANG', 'LC_ALL', 'TZ'];

/**
 * Runs `bash -c` with cwd = the seat workspace and a minimal env. This is process-level scoping,
 * not a security boundary: use a container backend for untrusted models.
 */
export class LocalDirSandbox implements BashBackend {
  constructor(
    readonly root: string,
    private maxOutputChars = 8000,
  ) {}

  async init(): Promise<this> {
    await mkdir(resolve(this.root, 'scratch'), { recursive: true });
    return this;
  }

  private path(relPath: string): string {
    const full = resolve(this.root, relPath);
    if (relative(this.root, full).startsWith('..')) throw new Error(`path escapes workspace: ${relPath}`);
    return full;
  }

  private truncate(text: string): string {
    if (text.length <= this.maxOutputChars) return text;
    return `${text.slice(0, this.maxOutputChars)}\n[... truncated ${text.length - this.maxOutputChars} chars]`;
  }

  exec(command: string, timeoutMs: number): Promise<ExecResult> {
    const env = Object.fromEntries(ENV_ALLOWLIST.filter((k) => process.env[k]).map((k) => [k, process.env[k]!]));
    const child = spawn('bash', ['-c', command], {
      cwd: this.root,
      env: { ...env, HOME: this.root, TERM: 'dumb' },
      detached: true, // own process group, so a timeout kills the whole tree
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    const timer = setTimeout(() => {
      timedOut = true;
      process.kill(-child.pid!, 'SIGKILL');
    }, timeoutMs);
    return new Promise((done) =>
      child.on('close', (exitCode) => {
        clearTimeout(timer);
        done({ exitCode, stdout: this.truncate(stdout), stderr: this.truncate(stderr), timedOut });
      }),
    );
  }

  async appendFile(relPath: string, content: string): Promise<void> {
    const full = this.path(relPath);
    await mkdir(dirname(full), { recursive: true });
    await appendFile(full, content);
  }

  async writeFile(relPath: string, content: string): Promise<void> {
    const full = this.path(relPath);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, content);
  }

  async close(): Promise<void> {}
}
