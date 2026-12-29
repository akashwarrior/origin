import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";

import { setModelClient } from "@/ai/config";
import { Inbox, runLoop, type LoopOptions } from "@/ai/loop";
import { fakeModel, sent, streamed } from "@/ai/test/fakes";
import { tool } from "@/ai/tools/tool";

vi.mock("node:timers/promises", () => ({ setTimeout: async () => undefined }));

afterEach(() => setModelClient(undefined));

function run(overrides: Partial<LoopOptions> = {}) {
  return runLoop({
    purpose: "agent",
    instructions: "",
    messages: [{ role: "user", content: "Go" }],
    tools: {},
    maxSteps: 1,
    signal: new AbortController().signal,
    ...overrides,
  });
}

it("rejects inherited tool names and lets the model recover", async () => {
  setModelClient(
    fakeModel([streamed({ toolName: "constructor", input: {} }), streamed({ text: "Recovered." })]),
  );
  const result = await run({ maxSteps: 2 });
  expect(result.responseMessages[1]).toMatchObject({
    role: "tool",
    content: [{ output: { value: expect.stringContaining("No tool named constructor") } }],
  });
  expect(result.text).toBe("Recovered.");
});

it("reads interrupts that arrived during a worker handoff before calling the model", async () => {
  const model = fakeModel([streamed({ text: "Understood." })]);
  setModelClient(model);
  const inbox = new Inbox();
  inbox.steer("live", { role: "user", content: "New report" });
  inbox.restore(new Inbox().snapshot());
  const pending = ["Pause the rollout"];
  inbox.refresh = async () => {
    const content = pending.shift();
    if (content) inbox.steer("interrupt", { role: "user", content });
  };
  await run({ inbox });
  expect(sent(model.calls[0])).toContain("Pause the rollout");
  expect(sent(model.calls[0])).toContain("New report");
});

it("leaves a waiting message unread when no step is left to answer it", async () => {
  setModelClient(fakeModel([streamed({ text: "Done." })]));
  const inbox = new Inbox();
  inbox.queue("check", { role: "user", content: "Check your work." });
  const result = await run({ inbox });
  expect(result.text).toBe("Done.");
  expect(result.responseMessages.at(-1)?.role).toBe("assistant");
  expect(inbox.handedOver.has("check")).toBe(false);
});

it("lets the model recover when a client tool receives invalid input", async () => {
  const ask = tool({
    description: "Ask the user",
    inputSchema: z.strictObject({ question: z.string().min(1) }),
  });
  setModelClient(
    fakeModel([
      streamed({ toolName: "ask", input: { question: "" } }),
      streamed({ toolName: "ask", input: { question: "Which DB?" } }),
    ]),
  );
  const result = await run({ tools: { ask }, maxSteps: 3 });
  expect(result.steps).toHaveLength(2);
  expect(result.awaitingClient).toBe(true);
});

it("retries a transient mid-stream failure before any tools or text ran", async () => {
  let calls = 0;
  setModelClient({
    async stream() {
      calls += 1;
      if (calls === 1) {
        return (async function* () {
          yield {
            type: "error",
            code: null,
            message: "Upstream stream reset",
            param: null,
            sequence_number: 0,
          } as never;
        })();
      }
      return (async function* () {
        for (const event of streamed({ text: "Recovered." })) yield event;
      })();
    },
  });
  const result = await run();
  expect(calls).toBe(2);
  expect(result.text).toBe("Recovered.");
});

it("does not retry non-retryable 4xx API errors", async () => {
  let calls = 0;
  setModelClient({
    async stream() {
      calls += 1;
      throw Object.assign(new Error("Bad request"), { status: 400 });
    },
  });
  await expect(run()).rejects.toThrow("Bad request");
  expect(calls).toBe(1);
});

it("rejects a stream that ends without a terminal response event", async () => {
  setModelClient(fakeModel([streamed({ text: "Partial" }).slice(0, -1)]));
  await expect(run()).rejects.toThrow("ended before completion");
});

it("resumes a timed-out model request after a completed step without repeating the tool", async () => {
  const controller = new AbortController();
  const clock = vi.spyOn(Date, "now").mockReturnValue(100);
  const model = fakeModel([
    streamed({ toolName: "check", input: {} }),
    () => {
      clock.mockReturnValue(270_000);
      controller.abort(new DOMException("Worker deadline", "TimeoutError"));
      return streamed({ text: "Lost" });
    },
    streamed({ text: "Done." }),
  ]);
  setModelClient(model);
  const execute = vi.fn(async () => "checked");
  const tools = { check: tool({ description: "Check", inputSchema: z.strictObject({}), execute }) };
  try {
    const first = await run({ maxSteps: 2, tools, signal: controller.signal, pauseAt: 250_000 });
    expect(first.paused).toBe(true);
    const resumed = await run({ maxSteps: 2, tools, progress: first });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(sent(model.calls[2])).toContain("checked");
    expect(resumed.text).toBe("Done.");
  } finally {
    clock.mockRestore();
  }
});

it("does not requeue an interrupted model response once a tool has started", async () => {
  const controller = new AbortController();
  const clock = vi.spyOn(Date, "now").mockReturnValue(100);
  const model = fakeModel([
    streamed({ toolName: "write", input: {}, toolCallId: "first" }),
    streamed({ toolName: "write", input: {}, toolCallId: "second" }),
  ]);
  setModelClient(model);
  const write = tool({
    description: "Write",
    inputSchema: z.strictObject({}),
    async execute(_, { toolCallId }) {
      if (toolCallId === "second") {
        clock.mockReturnValue(270_000);
        controller.abort(new DOMException("Worker deadline", "TimeoutError"));
      }
      return "written";
    },
  });
  try {
    await expect(
      run({ maxSteps: 2, tools: { write }, signal: controller.signal, pauseAt: 250_000 }),
    ).rejects.toMatchObject({ name: "TimeoutError" });
    expect(model.calls).toHaveLength(2);
  } finally {
    clock.mockRestore();
  }
});
