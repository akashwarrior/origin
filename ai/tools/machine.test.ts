import { execFileSync } from "node:child_process";

import { describe, expect, it } from "vitest";

import { fakeEnv } from "@/ai/test/fakes";
import { editFile, findFiles, readFile, searchCode, shell } from "@/ai/tools/machine";
import { cleanOutput, headTail } from "@/ai/tools/output";

const options = { toolCallId: "call_1", messages: [], context: {} } as never;
const signal = new AbortController().signal;

describe("command output", () => {
  it("removes colour codes and progress redraws", () => {
    expect(cleanOutput("\u001b[32m✓ ok\u001b[0m\n 10%\r 50%\r100%\ndone\r\n")).toBe("✓ ok\n100%\ndone\n");
  });

  it("keeps the start and the end of long output", () => {
    const lines = Array.from({ length: 5_000 }, (_, i) => `line ${i}`).join("\n");
    const cut = headTail(lines, 1_000, 2_000, "See the log");
    expect(cut.length).toBeLessThan(3_200);
    expect(cut.startsWith("line 0\n")).toBe(true);
    expect(cut.endsWith("line 4999")).toBe(true);
    expect(cut).toMatch(/…\[\d+ characters \(\d+ lines\) omitted\. See the log\]…/);
  });
});

describe("shell", () => {
  it("keeps the command's exit code through the log, without failing pipes that close early", async () => {
    const env = fakeEnv();
    const commands: string[] = [];
    env.run = async (command) => {
      commands.push(command);
      return { exitCode: 0, output: "", timedOut: false };
    };
    const exitOf = async (command: string) => {
      await shell(env, signal).execute!({ command, timeoutSeconds: 60 }, options);
      try {
        execFileSync(
          "bash",
          ["-c", commands.at(-1)!.replaceAll("/tmp/agent/output", "/tmp/agent-test-output")],
          { stdio: "ignore" },
        );
        return 0;
      } catch (error) {
        return (error as { status: number }).status;
      }
    };
    expect(await exitOf("yes | head -n 1")).toBe(0);
    expect(await exitOf("echo hi; exit 3")).toBe(3);
  });

  it("logs the whole output on the machine and shows its start and end", async () => {
    const env = fakeEnv();
    const calls: Array<{ command: string }> = [];
    env.run = async (command) => {
      calls.push({ command });
      return { exitCode: 1, output: `${"x\n".repeat(20_000)}Error: boom`, timedOut: false };
    };
    const result = (await shell(env, signal).execute!(
      { command: "npm test", timeoutSeconds: 60 },
      options,
    )) as { status: string; output: string };
    expect(calls[0].command).toContain("tee /tmp/agent/output/call_1.log");
    expect(calls[0].command).toContain("set -o pipefail");
    expect(result.status).toBe("error");
    expect(result.output.endsWith("Error: boom")).toBe(true);
    expect(result.output).toContain("/tmp/agent/output/call_1.log");
    expect(result.output.length).toBeLessThan(17_000);
  });
});

describe("readFile", () => {
  it("still attaches the image and reports a failed save without exposing storage errors", async () => {
    const env = fakeEnv({ inspect: () => "iVBORw0KGgo=" });
    env.assets = {
      describe: async () => [],
      read: async () => new Uint8Array(),
      save: async () => {
        throw new Error("private storage detail");
      },
    };
    const attached: unknown[] = [];
    const result = await readFile(env, signal, (image) => attached.push(image)).execute!(
      { path: "shot.png", limit: 10 },
      options,
    );
    expect(result).toMatchObject({ attached: true, error: { code: "IMAGE_SAVE_FAILED" } });
    expect(JSON.stringify(result)).not.toContain("private storage detail");
    expect(attached).toMatchObject([{ base64: "iVBORw0KGgo=" }]);
  });

  it("cuts very long lines and refuses binary files", async () => {
    const env = fakeEnv({
      files: { "/w/min.js": `a\n${"y".repeat(10_000)}\nb`, "/w/img.png": "PNG\u0000\u0001" },
    });
    const read = readFile(env, signal).execute!;
    const text = (await read({ path: "/w/min.js", limit: 100 }, options)) as { content: string };
    expect(text.content).toContain("[line cut: 10000 characters]");
    expect(text.content.length).toBeLessThan(2_200);
    expect(await read({ path: "/w/img.png", limit: 100 }, options)).toMatchObject({
      error: { code: "BINARY_FILE" },
    });
  });
});

describe("editFile", () => {
  it("applies several edits in one call, or none", async () => {
    const env = fakeEnv({ files: { "/w/a.ts": "const a = 1;\nconst b = 2;\n" } });
    const edit = editFile(env, signal).execute!;
    expect(
      await edit(
        {
          path: "/w/a.ts",
          edits: [
            { oldString: "a = 1", newString: "a = 10", replaceAll: false },
            { oldString: "b = 2", newString: "b = 20", replaceAll: false },
          ],
        },
        options,
      ),
    ).toMatchObject({ status: "success", changed: "Replaced 2 block(s) at line 1, 2." });
    expect(env.files.get("/w/a.ts")).toBe("const a = 10;\nconst b = 20;\n");

    const failed = await edit(
      {
        path: "/w/a.ts",
        edits: [
          { oldString: "a = 10", newString: "a = 0", replaceAll: false },
          { oldString: "nope", newString: "", replaceAll: false },
        ],
      },
      options,
    );
    expect(failed).toMatchObject({ status: "error", error: { code: "NO_MATCH" } });
    expect(JSON.stringify(failed)).toContain("Edit 2 of 2");
    expect(env.files.get("/w/a.ts")).toBe("const a = 10;\nconst b = 20;\n");
  });
});

describe("readFile limits", () => {
  it("stops at 50 KB and says where to continue", async () => {
    const env = fakeEnv({
      files: { "/w/big.txt": Array.from({ length: 3_000 }, (_, i) => `${i} ${"z".repeat(60)}`).join("\n") },
    });
    const result = (await readFile(env, signal).execute!({ path: "/w/big.txt", limit: 2_000 }, options)) as {
      content: string;
      more: string;
    };
    expect(result.content.length).toBeLessThanOrEqual(50_000);
    expect(result.more).toMatch(/read again with offset \d+/);
  });

  it("attaches images instead of returning text and returns a shareable URL when asset storage is available", async () => {
    const seen: Array<{ script: string; env?: Record<string, string>; outputLimit?: number }> = [];
    const saved: Array<{ filename: string; mediaType: string; size: number }> = [];
    const env = fakeEnv();
    env.inspect = async (script, opts) => {
      seen.push({ script, env: opts?.env, outputLimit: opts?.outputLimit });
      return { exitCode: 0, stdout: "iVBORw0KGgo=", stderr: "" };
    };
    env.assets = {
      describe: async () => [],
      read: async () => new Uint8Array(),
      save: async ({ filename, mediaType, bytes }) => {
        saved.push({ filename, mediaType, size: bytes.byteLength });
        return { id: "asset-1", url: "/api/assets/asset-1" };
      },
    };
    const attached: unknown[] = [];
    const result = await readFile(env, signal, (image) => attached.push(image)).execute!(
      { path: "/w/$(shot).png", limit: 10 },
      options,
    );
    expect(result).toMatchObject({ status: "success", imageUrl: "/api/assets/asset-1" });
    expect(seen[0].script).not.toContain("$(shot)");
    expect(seen[0].env?.READ_PATH).toBe("/w/$(shot).png");
    expect(seen[0].outputLimit).toBeGreaterThanOrEqual(6_666_668);
    expect(attached).toEqual([
      { assetId: "asset-1", path: "/w/$(shot).png", mediaType: "image/png", base64: "iVBORw0KGgo=" },
    ]);
    expect(saved).toEqual([{ filename: "$(shot).png", mediaType: "image/png", size: 8 }]);
  });
});

describe("searchCode", () => {
  it("searches literally when asked, and caps the results", async () => {
    const scripts: Array<{ script: string; env?: Record<string, string> }> = [];
    const env = fakeEnv();
    env.inspect = async (script, opts) => {
      scripts.push({ script, env: opts?.env });
      return { exitCode: 0, stdout: "a.ts:1:x\n".repeat(200), stderr: "" };
    };
    const result = await searchCode(env, signal).execute!(
      { pattern: "foo(", literal: true, caseInsensitive: false, filesOnly: false, context: 2 },
      options,
    );
    expect(scripts[0].script).toContain(" -F ");
    expect(scripts[0].script).toContain("-C2");
    expect(scripts[0].env?.SEARCH_PATTERN).toBe("foo(");
    expect(result).toMatchObject({ more: expect.stringContaining("first 200 lines") });
  });
});

describe("readFile on a directory", () => {
  it("lists it instead of failing", async () => {
    const env = fakeEnv({
      inspect: (script) => (script.includes("ls -1Ap") ? "<directory>\nsrc/\npackage.json\n" : ""),
    });
    const result = await readFile(env, signal).execute!({ path: "/workspace/app", limit: 10 }, options);
    expect(result).toMatchObject({ directory: true, entries: "src/\npackage.json" });
  });
});

describe("searchCode errors", () => {
  it("reports rg's error instead of no matches", async () => {
    const env = fakeEnv();
    env.inspect = async () => ({ exitCode: 0, stdout: "", stderr: "regex parse error: unclosed group" });
    const result = await searchCode(env, signal).execute!(
      { pattern: "foo(", literal: false, caseInsensitive: false, filesOnly: false, context: 0 },
      options,
    );
    expect(result).toMatchObject({
      status: "error",
      error: { code: "SEARCH_FAILED", message: "regex parse error: unclosed group" },
    });
  });
});

describe("findFiles", () => {
  it("preserves diagnostics and distinguishes errors from a glob with no matches", async () => {
    const env = fakeEnv();
    const find = findFiles(env, signal).execute!;
    env.inspect = async (script) => {
      expect(script).not.toContain("2>/dev/null");
      expect(script).toContain("pipefail");
      return { exitCode: 2, stdout: "", stderr: "rg: unclosed character class" };
    };
    expect(await find({ pattern: "[" }, options)).toMatchObject({
      error: { code: "FIND_FAILED", message: "rg: unclosed character class" },
    });
    env.inspect = async () => ({ exitCode: 1, stdout: "", stderr: "" });
    expect(await find({ pattern: "*.lua" }, options)).toMatchObject({ count: 0, files: "No files match." });
    env.inspect = async () => ({ exitCode: 141, stdout: "file\n".repeat(500), stderr: "" });
    expect(await find({ pattern: "*" }, options)).toMatchObject({ count: 500, truncated: true });
  });
});
