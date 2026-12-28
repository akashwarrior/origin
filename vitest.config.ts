import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

// A Git hook can export its own index and worktree into every temporary repo.
for (const key of [
  "GIT_DIR",
  "GIT_COMMON_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
]) {
  delete process.env[key];
}

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL(".", import.meta.url)) } },
  test: {
    env: { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
    include: ["ai/**/*.test.ts", "lib/**/*.test.ts"],
    environment: "node",
  },
});
