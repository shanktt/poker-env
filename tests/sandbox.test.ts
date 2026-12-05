import { mkdtemp, readFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { LocalDirSandbox } from '../src/harness/sandbox.ts';

let root: string;
let box: LocalDirSandbox;

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'poker-sandbox-')));
  box = await new LocalDirSandbox(root, 200).init();
});

describe('LocalDirSandbox', () => {
  it('runs in the seat workspace with scratch/ available', async () => {
    const r = await box.exec('pwd; ls', 5000);
    expect(r).toMatchObject({ exitCode: 0, timedOut: false });
    expect(r.stdout).toBe(`${root}\nscratch\n`);
  });

  it('strips API keys and other host env vars', async () => {
    const keys = ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY', 'XAI_API_KEY'];
    for (const k of keys) process.env[k] = 'secret-value';
    const r = await box.exec('env', 5000);
    expect(r.stdout).not.toContain('secret-value');
    for (const k of keys) expect(r.stdout).not.toContain(k);
    expect((await box.exec('echo $HOME', 5000)).stdout).toBe(`${root}\n`);
  });

  it('kills commands (and their children) at the timeout', async () => {
    const t0 = performance.now();
    const r = await box.exec('sleep 5 & sleep 5; echo done', 300);
    expect(r.timedOut).toBe(true);
    expect(r.stdout).not.toContain('done');
    expect(performance.now() - t0).toBeLessThan(2000);
  });

  it('truncates long output', async () => {
    const r = await box.exec('printf "a%.0s" $(seq 1 1000); echo oops >&2', 5000);
    expect(r.stdout).toMatch(/^a{200}\n\[\.\.\. truncated 800 chars\]$/);
    expect(r.stderr).toBe('oops\n');
  });

  it('reports non-zero exit codes', async () => {
    expect((await box.exec('exit 3', 5000)).exitCode).toBe(3);
  });

  it('writes files inside the workspace only', async () => {
    await box.appendFile('history.log', 'a\n');
    await box.appendFile('history.log', 'b\n');
    expect(await readFile(join(root, 'history.log'), 'utf8')).toBe('a\nb\n');
    await expect(box.writeFile('../escape.txt', 'x')).rejects.toThrow(/escapes workspace/);
  });
});
