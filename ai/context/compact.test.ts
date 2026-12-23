import { afterEach, describe, expect, it } from "vitest";

import { setModelClient } from "@/ai/config";
import { compactContext, isCheckpoint } from "@/ai/context/compact";
import { estimateTokens } from "@/ai/context/estimate";
import type { ModelMessage } from "@/ai/model/messages";
import { fakeEnv, fakeModel, sent, streamed, text, toolStep, type Reply } from "@/ai/test/fakes";

afterEach(() => setModelClient(undefined));
/** A summary model answering with `replies` in turn. */
function model(...replies: Reply[]) {
  const fake = fakeModel(replies);
  setModelClient(fake);
  return fake;
}

const SUMMARY = "## Goal\nFix the cart total.\n\n## Next Steps\n1. Run the tests.";
const gitState = "## /workspace/shop\n## fix/cart...origin/fix/cart\n M src/cart.js\n src/cart.js | 4 ++--";
const env = fakeEnv({ inspect: () => gitState });

const textOf = (message: ModelMessage) =>
  typeof message.content === "string"
    ? message.content
    : message.content.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("");
const promptOf = (fake: ReturnType<typeof model>) => sent(fake.calls.at(-1)!);

function session(): ModelMessage[] {
  return [
    {
      role: "user",
      content: [
        {
          type: "text",
          text: "Fix the cart total; it shows $0.30000000000000004. Match the attached design.",
        },
        { type: "file", assetId: "design", mediaType: "image/png", filename: "design.png" },
      ],
    },
    ...toolStep("r1", "readFile", { path: "/workspace/shop/src/cart.js" }, text(20_000)),
    ...toolStep(
      "e1",
      "editFile",
      { path: "/workspace/shop/src/cart.js", oldString: "a", newString: "b" },
      "ok",
    ),
    { role: "user", content: "Also keep two decimals in formatPrice." },
    ...toolStep("s1", "shell", { command: "npm test" }, text(20_000)),
    ...toolStep("s2", "shell", { command: "npm test -- cart" }, "2 passing"),
  ];
}

describe("compactContext", () => {
  it("replaces older history with one checkpoint and keeps the newest step verbatim", async () => {
    model(streamed({ text: SUMMARY }));
    const messages = session();
    const result = await compactContext({
      messages,
      env,
      keepRecentTokens: 1_000,
      requiredAssetIds: ["design"],
    });

    const [checkpoint, ...tail] = result.messages;
    expect(isCheckpoint(checkpoint)).toBe(true);
    expect(tail).toEqual(messages.slice(-2));
    expect(tail[0].role).toBe("assistant");
    expect(result.summarized).toBe(true);
    expect(result.compactedTokens).toBeLessThan(estimateTokens(messages) / 5);

    const body = textOf(checkpoint);
    expect(body).toContain(SUMMARY);
    // Every user message, verbatim, in order.
    expect(body.indexOf("Fix the cart total; it shows $0.30000000000000004.")).toBeLessThan(
      body.indexOf("Also keep two decimals in formatPrice."),
    );
    expect(body).toContain('"modified": [\n    "/workspace/shop/src/cart.js"');
    expect(body).toContain(" M src/cart.js");
    // The attachment the user sent comes along.
    expect(Array.isArray(checkpoint.content) && checkpoint.content.some((p) => p.type === "file")).toBe(true);
  });

  it("updates the previous summary instead of starting over", async () => {
    const fake = model(streamed({ text: SUMMARY }), streamed({ text: "## Goal\nUpdated." }));
    const first = await compactContext({ messages: session(), env, keepRecentTokens: 1_000 });
    const continued = [
      ...first.messages,
      { role: "user" as const, content: "Now add a changelog entry." },
      ...toolStep("w1", "writeFile", { path: "/workspace/shop/CHANGELOG.md", content: "x" }, text(5_000)),
      ...toolStep("g1", "shell", { command: "git status" }, "clean"),
    ];
    const second = await compactContext({ messages: continued, env, keepRecentTokens: 500 });

    expect(promptOf(fake)).toContain("<previous-summary>");
    expect(promptOf(fake)).toContain("Fix the cart total.");
    const body = textOf(second.messages[0]);
    expect(body).toContain("Updated.");
    expect(body).toContain("Fix the cart total; it shows $0.30000000000000004.");
    expect(body).toContain("Now add a changelog entry.");
    expect(body).toContain("/workspace/shop/CHANGELOG.md");
    expect(body).toContain("/workspace/shop/src/cart.js");
  });

  it("falls back to a checkpoint without a summary when the summary is cut off or fails", async () => {
    for (const reply of [
      streamed({ text: "## Goal\nHalf", finish: "length" }),
      async (): Promise<never> => {
        throw new Error("provider down");
      },
    ]) {
      model(reply as Reply);
      const result = await compactContext({ messages: session(), env, keepRecentTokens: 1_000 });
      expect(result.summarized).toBe(false);
      const body = textOf(result.messages[0]);
      expect(body).toContain("The summary could not be written.");
      expect(body).toContain("Also keep two decimals in formatPrice.");
    }
  });

  it("never separates a tool result from its call", async () => {
    model(streamed({ text: SUMMARY }));
    for (const keep of [10, 500, 6_000, 25_000]) {
      const { messages } = await compactContext({ messages: session(), env, keepRecentTokens: keep });
      expect(messages[1]?.role).not.toBe("tool");
    }
  });

  it("does not overflow retained attachments when required attachments fill the budget", async () => {
    model(streamed({ text: SUMMARY }));
    const requiredIds = Array.from({ length: 10 }, (_, i) => `req-${i}`);
    const extraIds = Array.from({ length: 5 }, (_, i) => `extra-${i}`);
    const messages: ModelMessage[] = [
      {
        role: "user",
        content: [
          { type: "text", text: "Check all files" },
          ...[...requiredIds, ...extraIds].map((assetId) => ({
            type: "file" as const,
            assetId,
            mediaType: "image/png",
            filename: `${assetId}.png`,
          })),
        ],
      },
      ...toolStep("s1", "shell", { command: "echo hi" }, text(20_000)),
      ...toolStep("s2", "shell", { command: "echo ok" }, "ok"),
    ];
    const result = await compactContext({
      messages,
      env,
      keepRecentTokens: 1_000,
      requiredAssetIds: requiredIds,
    });
    const checkpoint = result.messages[0];
    const keptFiles = Array.isArray(checkpoint.content)
      ? checkpoint.content.filter((part) => part.type === "file").map((part) => part.assetId)
      : [];
    expect(keptFiles).toEqual(requiredIds);
  });
});
