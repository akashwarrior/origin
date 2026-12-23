import { afterEach, expect, it } from "vitest";
import { z } from "zod";

import { setModelClient } from "@/ai/config";
import { Inbox, runLoop } from "@/ai/loop";
import { fakeModel, streamed } from "@/ai/test/fakes";
import { tool } from "@/ai/tools/tool";

afterEach(() => setModelClient(undefined));

it("leaves a waiting message unread when no step is left to answer it", async () => {
  setModelClient(fakeModel([streamed({ text: "Done." })]));
  const inbox = new Inbox();
  inbox.queue("check", { role: "user", content: "Check your work." });
  const result = await runLoop({
    purpose: "agent",
    instructions: "",
    messages: [{ role: "user", content: "Go" }],
    tools: {},
    maxSteps: 1,
    signal: new AbortController().signal,
    inbox,
  });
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
  const result = await runLoop({
    purpose: "agent",
    instructions: "",
    messages: [{ role: "user", content: "Go" }],
    tools: { ask },
    maxSteps: 3,
    signal: new AbortController().signal,
  });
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
  const result = await runLoop({
    purpose: "agent",
    instructions: "",
    messages: [{ role: "user", content: "Go" }],
    tools: {},
    maxSteps: 1,
    signal: new AbortController().signal,
  });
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
  await expect(
    runLoop({
      purpose: "agent",
      instructions: "",
      messages: [{ role: "user", content: "Go" }],
      tools: {},
      maxSteps: 1,
      signal: new AbortController().signal,
    }),
  ).rejects.toThrow("Bad request");
  expect(calls).toBe(1);
});

it("rejects a stream that ends without a terminal response event", async () => {
  setModelClient(fakeModel([streamed({ text: "Partial" }).slice(0, -1)]));
  await expect(
    runLoop({
      purpose: "agent",
      instructions: "",
      messages: [{ role: "user", content: "Go" }],
      tools: {},
      maxSteps: 1,
      signal: new AbortController().signal,
    }),
  ).rejects.toThrow("ended before completion");
});
