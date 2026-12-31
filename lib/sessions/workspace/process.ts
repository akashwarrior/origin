import { spawn } from 'node:child_process';

export type ProcessResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  truncated: boolean;
};

export type ProcessOptions = {
  stdin?: string | Buffer;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Bytes kept from the end of each stream. */
  outputLimit?: number;
  cwd?: string;
  env?: Record<string, string>;
};

const DEFAULT_LIMIT = 256 * 1024;

/** Keeps the last `limit` bytes written to it. */
class Tail {
  #chunks: Buffer[] = [];
  #bytes = 0;
  truncated = false;
  readonly limit: number;
  constructor(limit: number) {
    this.limit = limit;
  }
  push(chunk: Buffer) {
    this.#chunks.push(chunk);
    this.#bytes += chunk.length;
    while (this.#bytes > this.limit && this.#chunks.length) {
      this.truncated = true;
      const first = this.#chunks[0];
      const excess = this.#bytes - this.limit;
      if (first.length <= excess) {
        this.#chunks.shift();
        this.#bytes -= first.length;
      } else {
        this.#chunks[0] = first.subarray(excess);
        this.#bytes -= excess;
      }
    }
  }
  toString() {
    return Buffer.concat(this.#chunks).toString('utf8');
  }
}

export function runProcess(
  binary: string,
  args: string[],
  options: ProcessOptions,
): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    const { signal } = options;
    if (signal?.aborted) {
      return reject(signal.reason ?? new Error('Cancelled'));
    }

    const child = spawn(binary, args, {
      cwd: options.cwd,
      stdio: [options.stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      env: options.env ? { ...process.env, ...options.env } : process.env,
    });
    const limit = options.outputLimit ?? DEFAULT_LIMIT;
    const stdout = new Tail(limit);
    const stderr = new Tail(limit);
    let timedOut = false;
    let settled = false;

    child.stdout!.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr!.on('data', (chunk: Buffer) => stderr.push(chunk));
    if (options.stdin !== undefined && child.stdin) {
      child.stdin.on('error', () => undefined);
      child.stdin.end(options.stdin);
    }

    const stop = (signal: NodeJS.Signals) => {
      child.kill(signal);
      // Descendants can hold pipes open after the shell exits. Release them so
      // runCommand can finish cancelling the process group.
      child.stdin?.destroy();
      child.stdout!.destroy();
      child.stderr!.destroy();
    };
    const timer = options.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          stop('SIGKILL');
        }, options.timeoutMs)
      : undefined;
    const abort = () => stop('SIGTERM');
    signal?.addEventListener('abort', abort, { once: true });

    const done = () => {
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    };
    child.once('error', error => {
      if (settled) {
        return;
      }
      done();
      reject(
        /ENOENT/.test(String(error))
          ? new Error(`${binary} is not installed or not on PATH.`)
          : error,
      );
    });
    child.once('close', code => {
      if (settled) {
        return;
      }
      done();
      resolve({
        exitCode: code ?? (timedOut ? 124 : 137),
        stdout: stdout.toString(),
        stderr: stderr.toString(),
        timedOut,
        truncated: stdout.truncated || stderr.truncated,
      });
    });
  });
}
