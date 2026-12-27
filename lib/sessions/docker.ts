import {
  runProcess,
  type ProcessOptions as DockerOptions,
  type ProcessResult as DockerResult,
} from "./workspace/process";
export type { DockerOptions };
export function docker(args: string[], options: DockerOptions = {}): Promise<DockerResult> {
  return runProcess("docker", args, options);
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
