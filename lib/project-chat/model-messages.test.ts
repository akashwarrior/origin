import { expect, it } from "vitest";

import { answeredQuestions, rowModelMessages } from "@/lib/project-chat/model-messages";
import type { ProjectChatMessage } from "@/lib/project-chat/protocol";

const parts = (value: unknown) => value as ProjectChatMessage["parts"];

it("puts a user message's stored turn context just before it, and keeps attachments as references", () => {
  const messages = rowModelMessages({
    role: "USER",
    modelParts: null,
    modelContext: "<turn-context>1</turn-context>",
    parts: parts([
      { type: "text", text: "Match this" },
      {
        type: "file",
        url: "/api/assets/0b9f2a1e-3c4d-4e5f-8a6b-7c8d9e0f1a2b",
        mediaType: "image/png",
        filename: "a.png",
        size: 123,
      },
    ]),
  });
  expect(messages).toEqual([
    { role: "user", origin: "context", content: "<turn-context>1</turn-context>" },
    {
      role: "user",
      content: [
        { type: "text", text: "Match this" },
        {
          type: "file",
          assetId: "0b9f2a1e-3c4d-4e5f-8a6b-7c8d9e0f1a2b",
          mediaType: "image/png",
          filename: "a.png",
          size: 123,
        },
      ],
    },
  ]);
});

it("replays an assistant turn exactly as stored", () => {
  const modelParts = [
    {
      role: "assistant",
      content: [
        { type: "reasoning", id: "rs", text: "", encrypted: "E" },
        { type: "text", text: "Hi" },
      ],
    },
  ];
  expect(rowModelMessages({ role: "ASSISTANT", parts: [], modelParts, modelContext: null })).toBe(modelParts);
});

it("reads briefs and reports as user messages", () => {
  expect(
    rowModelMessages({
      role: "REPORT",
      parts: parts([{ type: "text", text: "<subagent-report>…" }]),
      modelParts: null,
      modelContext: null,
    }),
  ).toEqual([{ role: "user", origin: "report", content: [{ type: "text", text: "<subagent-report>…" }] }]);
});

it("turns the person's answers into the tool results the model continues from", () => {
  const stored = [
    {
      role: "assistant" as const,
      content: [{ type: "tool-call" as const, toolCallId: "q1", toolName: "requestUserInput", input: {} }],
    },
  ];
  const answered = parts([
    {
      type: "tool-requestUserInput",
      toolCallId: "q1",
      state: "output-available",
      input: {},
      output: { answers: [{ questionId: "db", selectedOptionId: "pg" }] },
    },
  ]);
  expect(answeredQuestions(stored, answered)).toEqual({
    role: "tool",
    content: [
      {
        type: "tool-result",
        toolCallId: "q1",
        toolName: "requestUserInput",
        output: { type: "json", value: { answers: [{ questionId: "db", selectedOptionId: "pg" }] } },
      },
    ],
  });
  expect(answeredQuestions([...stored, answeredQuestions(stored, answered)!], answered)).toBeNull();
});

it("puts the quoted message before a reply's own text", () => {
  expect(
    rowModelMessages({
      role: "USER",
      parts: parts([{ type: "text", text: "Why this one?" }]),
      metadata: { replyTo: { messageId: "m1", role: "assistant", text: "Use the second queue." } },
      modelParts: null,
      modelContext: null,
    }),
  ).toEqual([
    {
      role: "user",
      content: [
        { type: "text", text: '<reply-to source="your earlier reply">\nUse the second queue.\n</reply-to>' },
        { type: "text", text: "Why this one?" },
      ],
    },
  ]);
});
