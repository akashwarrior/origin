import { spawn } from "node:child_process";

type DockerResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  truncated: boolean;
};

export type DockerOptions = {
  stdin?: string | Buffer;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Bytes kept from the end of each stream. */
  outputLimit?: number;
  /** Called with each chunk of stdout and stderr as it arrives. */
  onOutput?: (chunk: string) => void;
  /** Extra environment for the docker client; `docker exec -e NAME` forwards NAME from it. */
  env?: Record<string, string>;
};

const DEFAULT_LIMIT = 256 * 1024;

/** Keeps the last `limit` bytes written to it. */
class Tail {
  #chunks: Buffer[] = [];
  #bytes = 0;
  truncated = false;
  constructor(private readonly limit: number) {}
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
    return Buffer.concat(this.#chunks).toString("utf8");
  }
}

export function docker(args: string[], options: DockerOptions = {}): Promise<DockerResult> {
  return runProcess("docker", args, options);
}

export function runProcess(binary: string, args: string[], options: DockerOptions): Promise<DockerResult> {
  return new Promise((resolve, reject) => {
    const { signal } = options;
    if (signal?.aborted) return reject(signal.reason ?? new Error("Cancelled"));

    const child = spawn(binary, args, {
      stdio: [options.stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      env: options.env ? { ...process.env, ...options.env } : process.env,
    });
    const limit = options.outputLimit ?? DEFAULT_LIMIT;
    const stdout = new Tail(limit);
    const stderr = new Tail(limit);
    let timedOut = false;
    let settled = false;

    child.stdout!.on("data", (chunk: Buffer) => {
      stdout.push(chunk);
      options.onOutput?.(chunk.toString("utf8"));
    });
    child.stderr!.on("data", (chunk: Buffer) => {
      stderr.push(chunk);
      options.onOutput?.(chunk.toString("utf8"));
    });
    if (options.stdin !== undefined && child.stdin) {
      child.stdin.on("error", () => undefined);
      child.stdin.end(options.stdin);
    }

    const timer = options.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          child.kill("SIGKILL");
        }, options.timeoutMs)
      : undefined;
    const abort = () => child.kill("SIGTERM");
    signal?.addEventListener("abort", abort, { once: true });

    const done = () => {
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    };
    child.once("error", (error) => {
      if (settled) return;
      done();
      reject(/ENOENT/.test(String(error)) ? new Error(`${binary} is not installed or not on PATH.`) : error);
    });
    child.once("close", (code) => {
      if (settled) return;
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

export function dockerFailure(action: string, result: DockerResult) {
  const detail = (result.stderr || result.stdout).trim().slice(-2_000);
  if (/cannot connect to the docker daemon|is the docker daemon running/i.test(detail)) {
    return new Error("Cannot connect to Docker. Start the Docker daemon and try again.");
  }
  if (/permission denied.*docker\.sock/i.test(detail)) {
    return new Error(
      "No permission to use Docker. Add your user to the docker group or use rootless Docker.",
    );
  }
  return new Error(`${action} failed${detail ? `: ${detail}` : ""}`);
}
