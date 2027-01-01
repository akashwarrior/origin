import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { Writable } from 'node:stream';

export interface ProcessResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  truncated: boolean;
}

export interface ProcessOptions {
  stdin?: string | Buffer;
  /** Capture raw stdout instead of decoding file contents as UTF-8. */
  stdout?: Tail;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Bytes kept from the end of each stream. */
  outputLimit?: number;
  cwd?: string;
  env?: Record<string, string>;
}

const DEFAULT_LIMIT = 256 * 1024;

/** Keeps the last `limit` bytes written to it. */
export class Tail extends Writable {
  #chunks: Buffer[] = [];
  #bytes = 0;
  truncated = false;
  readonly limit: number;
  constructor(limit: number) {
    super();
    this.limit = limit;
  }
  override _write(chunk: Buffer, _encoding: BufferEncoding, done: () => void) {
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
    done();
  }
  bytes() {
    return Buffer.concat(this.#chunks, this.#bytes);
  }
  override toString() {
    return this.bytes().toString('utf8');
  }
}

export async function runProcess(
  binary: string,
  args: string[],
  options: ProcessOptions,
): Promise<ProcessResult> {
  const { signal } = options;
  signal?.throwIfAborted();

  const child = spawn(binary, args, {
    cwd: options.cwd,
    stdio: [options.stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    env: options.env ? { ...process.env, ...options.env } : process.env,
  });
  const limit = options.outputLimit ?? DEFAULT_LIMIT;
  const stdout = options.stdout ?? new Tail(limit);
  const stderr = new Tail(limit);
  let timedOut = false;

  child.stdout!.pipe(stdout);
  child.stderr!.pipe(stderr);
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

  try {
    const [code] = await once(child, 'close');
    return {
      exitCode: code ?? (timedOut ? 124 : 137),
      stdout: options.stdout ? '' : stdout.toString(),
      stderr: stderr.toString(),
      timedOut,
      truncated: stdout.truncated || stderr.truncated,
    };
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      throw new Error(`${binary} is not installed or not on PATH.`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}
