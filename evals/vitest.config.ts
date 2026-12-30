import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { defineConfig } from "vitest/config";

const root = fileURLToPath(new URL("..", import.meta.url));

function modelKey() {
  if (process.env.MUSE_API_KEY) {
    return process.env.MUSE_API_KEY;
  }
  for (const file of [".env.local", ".env"]) {
    if (!existsSync(root + file)) {
      continue;
    }
    const key = parseEnv(readFileSync(root + file, "utf8")).MUSE_API_KEY;
    if (key) {
      return key;
    }
  }
  return "";
}

export default defineConfig({
  root,
  resolve: { alias: { "@": root } },
  test: {
    include: ["evals/run.eval.ts"],
    env: { MUSE_API_KEY: (process.env.EVAL_MODE ?? "agent") === "agent" ? modelKey() : "" },
    testTimeout: 24 * 60 * 60_000,
    environment: "node",
  },
});
