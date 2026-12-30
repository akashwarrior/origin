import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";

import type { AgentEnvironment } from "@/ai/environment";
import * as container from "@/lib/sessions/container";
import { ensureImage, IMAGE, WORKSPACE } from "@/lib/sessions/machine-image";

const run = promisify(execFile);

/** Every trial gets the same machine: the session image, the same limits, no network. */
const LIMITS = ["--cpus", "2", "--memory", "4g", "--network", "none"];

type EvalMachine = {
  env: AgentEnvironment;
  /** Runs a script as root in the machine, outside anything the agent sees. */
  sh(script: string): Promise<{ exitCode: number; output: string }>;
  copyIn(from: string, to: string): Promise<void>;
  remove(): Promise<void>;
};

export async function startMachine(): Promise<EvalMachine> {
  await ensureImage();
  const name = `eval-${randomUUID().slice(0, 8)}`;
  await run("docker", [
    "run",
    "-d",
    "--rm",
    "--label",
    "agent.eval=1",
    "--name",
    name,
    ...LIMITS,
    IMAGE,
    "sleep",
    "infinity",
  ]);
  const c = { name, workspace: WORKSPACE };
  const env: AgentEnvironment = {
    workspace: WORKSPACE,
    run: (command, options) => container.runCommand(c, command, options),
    startBackground: (processName, command, options) =>
      container.startBackground(c, processName, command, options),
    inspect: async (script, options) => {
      const result = await container.exec(c, script, {
        cwd: options?.cwd,
        env: options?.env,
        signal: options?.signal,
        timeoutMs: 120_000,
      });
      return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr };
    },
    readFileBytes: (path, limit, signal) => container.readFileBytes(c, path, limit, signal),
    readFile: (path, signal) => container.readFile(c, path, signal),
    writeFile: (path, content, signal) => container.writeFile(c, path, content, signal),
  };
  return {
    env,
    async sh(script) {
      const result = await container.exec(c, script, { timeoutMs: 300_000 });
      if (result.timedOut) {
        throw new Error(`Eval script timed out: ${script}`);
      }
      if (result.truncated) {
        throw new Error(`Eval script output truncated: ${script}`);
      }
      return { exitCode: result.exitCode, output: result.stdout + result.stderr };
    },
    async copyIn(from, to) {
      await run("docker", ["cp", from, `${name}:${to}`]);
    },
    async remove() {
      await run("docker", ["rm", "-f", name]).catch(() => undefined);
    },
  };
}
