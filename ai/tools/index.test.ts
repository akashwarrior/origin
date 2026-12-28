import { describe, expect, it } from "vitest";

import { agentTools } from "@/ai/tools";
import { validateUserInputResponse } from "@/ai/tools/request-user-input";
import { fakeEnv, memoryStore } from "@/ai/test/fakes";

const options = (id: string) => ({ toolCallId: id, messages: [], context: {} }) as never;

describe("tool call ordering", () => {
  it("saves plans in call order even when the first write takes longer", async () => {
    const env = fakeEnv();
    const gate = Promise.withResolvers<void>();
    const writes: string[] = [];
    env.savePlan = async ([item]) => {
      if (item.title === "first") await gate.promise;
      writes.push(item.title);
    };
    const { updatePlan } = agentTools(env, new AbortController().signal);
    const completed = Promise.all(
      ["first", "second"].map((title) =>
        updatePlan.execute!({ items: [{ title, status: "pending" }] }, options(title)),
      ),
    );
    gate.resolve();
    await completed;
    expect(writes).toEqual(["first", "second"]);
  });

  it("runs reads together, but a change waits for the calls before it and later reads wait for it", async () => {
    const env = fakeEnv({ files: { "/workspace/a": "1", "/workspace/b": "2" } });
    const order: string[] = [];
    const slow = env.readFile;
    env.readFile = async (path, signal) => {
      order.push(`start ${path}`);
      await new Promise((resolve) => setTimeout(resolve, path.endsWith("a") ? 20 : 5));
      order.push(`end ${path}`);
      return slow(path, signal);
    };
    const tools = agentTools(env, new AbortController().signal);
    const exec = <T>(tool: { execute?: (input: T, options: never) => unknown }, input: T, id: string) =>
      tool.execute!(input, options(id));

    await Promise.all([
      exec(tools.readFile, { path: "/workspace/a", offset: 1, limit: 10 }, "1"),
      exec(tools.readFile, { path: "/workspace/b", offset: 1, limit: 10 }, "2"),
      exec(tools.writeFile, { path: "/workspace/c", content: "3" }, "3"),
      exec(tools.readFile, { path: "/workspace/c", offset: 1, limit: 10 }, "4"),
    ]);
    // Both first reads start before either ends; the write waits for both; the last read sees the write.
    expect(order.slice(0, 2)).toEqual(["start /workspace/a", "start /workspace/b"]);
    expect(env.log.indexOf("write:/workspace/c")).toBeGreaterThan(env.log.lastIndexOf("read:/workspace/a"));
    expect(order.at(-1)).toBe("end /workspace/c");
  });
});

it("requires exactly one valid choice on an option-only question", () => {
  const question = {
    id: "mode",
    header: "Mode",
    question: "Which?",
    options: [
      { id: "a", label: "A" },
      { id: "b", label: "B" },
    ],
    allowFreeText: false,
  };
  const answer = (fields: object) =>
    validateUserInputResponse({ questions: [question] }, { answers: [{ questionId: "mode", ...fields }] });
  expect(answer({ selectedOptionId: "a" }).answers[0].selectedOptionId).toBe("a");
  expect(() => answer({ selectedOptionId: "a", text: "other" })).toThrow();
  expect(() => answer({ selectedOptionId: "", text: "other" })).toThrow();
  expect(() => answer({ text: "other" })).toThrow();
});

describe("remember", () => {
  it("saves, changes and deletes notes", async () => {
    const memory = memoryStore();
    const { remember } = agentTools({ ...fakeEnv(), memory }, new AbortController().signal);
    const call = (input: object) => remember.execute!({ repository: null, ...input } as never, options("m"));

    const saved = (await call({ action: "save", content: "Prefers small pull requests." })) as { id: string };
    expect(memory.notes).toMatchObject([
      { id: saved.id, repository: null, content: "Prefers small pull requests." },
    ]);
    await call({ action: "save", id: saved.id, repository: "acme/app", content: "Use pnpm." });
    expect(memory.notes).toMatchObject([{ repository: "acme/app", content: "Use pnpm." }]);
    expect(await call({ action: "delete", id: "missing" })).toMatchObject({ status: "error" });
    expect(await call({ action: "delete", id: saved.id })).toMatchObject({ status: "deleted" });
    expect(memory.notes).toHaveLength(0);
  });

  it("reports when there is no memory", async () => {
    const { remember } = agentTools(fakeEnv(), new AbortController().signal);
    expect(
      await remember.execute!({ action: "save", repository: null, content: "x" } as never, options("m")),
    ).toMatchObject({ error: { code: "MEMORY_UNAVAILABLE" } });
  });
});

it("preserves main tool order and limits execution to the main agent and workers", () => {
  const env = { ...fakeEnv(), browser: {} as NonNullable<ReturnType<typeof fakeEnv>["browser"]> };
  const signal = new AbortController().signal;
  expect(Object.keys(agentTools(env, signal, "main"))).toEqual([
    "updatePlan",
    "shell",
    "readFile",
    "searchCode",
    "findFiles",
    "fetchUrl",
    "webSearch",
    "editFile",
    "writeFile",
    "browser",
    "openPullRequest",
    "remember",
    "requestUserInput",
  ]);
  expect(Object.keys(agentTools(env, signal, "explore")).sort()).toEqual([
    "fetchUrl",
    "findFiles",
    "readFile",
    "searchCode",
    "webSearch",
  ]);
  expect(Object.keys(agentTools(env, signal, "side")).sort()).toEqual([
    "findFiles",
    "readFile",
    "searchCode",
  ]);
  expect(Object.keys(agentTools(env, signal, "worker"))).toEqual(
    expect.arrayContaining(["shell", "browser", "writeFile"]),
  );
});
