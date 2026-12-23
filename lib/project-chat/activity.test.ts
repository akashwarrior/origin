import { describe, expect, it } from "vitest";

import {
  conversationSegments,
  failedRunActivity,
  replyParts,
  segmentParts,
  stepCount,
  workGroups,
  type ChatPart,
} from "@/lib/project-chat/activity";

const activity = (runId: string, finishedAt: number | null = null) =>
  ({ type: "data-activity", id: runId, data: { runId, startedAt: 0, finishedAt, steps: 0 } }) as ChatPart;
const text = (value: string) => ({ type: "text", text: value }) as ChatPart;
const shell = (id: string) =>
  ({
    type: "tool-shell",
    toolCallId: id,
    state: "output-available",
    input: { command: "ls" },
    output: {},
  }) as ChatPart;
const step = { type: "step-start" } as ChatPart;
const usage = { type: "data-context-usage", id: "context-usage", data: { used: 10, limit: 100 } } as ChatPart;
const kinds = (parts: ChatPart[]) =>
  segmentParts(parts)
    .filter((segment) => !(segment.type === "data" && segment.part.type === "step-start"))
    .map((segment) =>
      segment.type === "work"
        ? `work:${segment.count}`
        : segment.type === "part"
          ? segment.part.type
          : segment.type,
    );

describe("reply layout", () => {
  it("puts all of a run's steps in one group, and a reply it kept working after among them", () => {
    const parts = [
      activity("r1"),
      step,
      shell("a"),
      step,
      shell("b"),
      step,
      text("Found it."),
      step,
      shell("c"),
      step,
      text("Fixed."),
    ];
    expect(kinds(parts)).toEqual(["run", "work:4", "text"]);
    expect(workGroups(parts, "r1").map((group) => group.length)).toEqual([4]);
    expect(stepCount(parts, "r1")).toBe(4);
  });

  it("numbers each run's groups from zero and keeps invisible parts without breaking a group", () => {
    const parts = [
      activity("r1"),
      step,
      shell("a"),
      usage,
      step,
      shell("b"),
      step,
      text("One."),
      activity("r2"),
      step,
      shell("c"),
      step,
      text("Two."),
    ];
    expect(kinds(parts)).toEqual(["run", "work:2", "data", "text", "run", "work:1", "text"]);
    expect(
      segmentParts(parts).flatMap((segment) =>
        segment.type === "work" ? [`${segment.runId}:${segment.group}`] : [],
      ),
    ).toEqual(["r1:0", "r2:0"]);
  });

  it("shows questions and preview chips after the group without splitting it, and drops empty thinking and blank text", () => {
    const question = {
      type: "tool-requestUserInput",
      toolCallId: "q",
      state: "input-available",
      input: {},
    } as ChatPart;
    const preview = {
      type: "tool-browser",
      toolCallId: "p",
      state: "output-available",
      input: { action: "preview", port: 3000 },
      output: {},
    } as ChatPart;
    const empty = { type: "reasoning", text: "  ", state: "done" } as ChatPart;
    expect(
      kinds([
        activity("r1"),
        step,
        empty,
        shell("a"),
        step,
        preview,
        text("  "),
        step,
        shell("b"),
        step,
        question,
      ]),
    ).toEqual(["run", "work:2", "tool-browser", "tool-requestUserInput"]);
  });
});

describe("saved replies", () => {
  it("keeps the reply, a one-step group as its step, and a placeholder for a larger group", () => {
    const parts = [
      activity("r1", 1),
      step,
      shell("a"),
      step,
      shell("b"),
      step,
      text("Found it."),
      step,
      shell("c"),
      step,
      text("Fixed."),
      usage,
    ];
    const saved = replyParts(parts);
    expect(saved.filter((part) => part.type !== "step-start").map((part) => part.type)).toEqual([
      "data-activity",
      "data-steps",
      "text",
      "data-context-usage",
    ]);
    expect(saved.find((part) => part.type === "data-steps")).toMatchObject({
      data: { runId: "r1", group: 0, count: 4 },
    });
    expect(
      replyParts([activity("r2", 1), step, shell("a"), step, text("Done.")])
        .filter((part) => part.type !== "step-start")
        .map((part) => part.type),
    ).toEqual(["data-activity", "tool-shell", "text"]);
    // The placeholder reads back as the same group, so its steps load into the right place.
    expect(kinds(saved)).toEqual(kinds(parts));
  });

  it("keeps what a failed run said along with its steps", () => {
    expect(
      failedRunActivity(
        [activity("r1"), step, shell("a"), step, text("Halfway."), step, shell("b")],
        "r1",
      ).map((part) => part.type),
    ).toEqual(["tool-shell", "text", "tool-shell"]);
  });
});

describe("narration", () => {
  const question = {
    type: "tool-requestUserInput",
    toolCallId: "q",
    state: "input-available",
    input: {},
  } as ChatPart;

  it("keeps text written alongside a tool call among the steps, and shows the final reply", () => {
    const parts = [
      activity("r1"),
      step,
      text("Installing dependencies."),
      shell("a"),
      step,
      shell("b"),
      step,
      text("Done: it runs on port 3000."),
    ];
    expect(kinds(parts)).toEqual(["run", "work:3", "text"]);
  });

  it("shows text that asks the user something, with its question", () => {
    expect(kinds([activity("r1"), step, shell("a"), step, text("Which database?"), question])).toEqual([
      "run",
      "work:1",
      "text",
      "tool-requestUserInput",
    ]);
  });

  it("reads a saved reply back the same way, narration and all", () => {
    const parts = [
      activity("r1", 1),
      step,
      text("Installing."),
      shell("a"),
      step,
      shell("b"),
      step,
      text("Done."),
    ];
    expect(kinds(replyParts(parts))).toEqual(kinds(parts));
  });
});

describe("published pull requests", () => {
  const publish = (title: string, status: "opened" | "updated", number = 7): ChatPart => ({
    type: "tool-openPullRequest",
    state: "output-available",
    toolCallId: title,
    input: { repoPath: "/workspace/web", title, body: "Full PR description", draft: false },
    output: { repository: "acme/web", url: `https://github.com/acme/web/pull/${number}`, number, status },
  });

  it("shows the result after the reply and keeps history lazy across reloads", () => {
    const parts = [
      activity("run"),
      step,
      shell("tests"),
      step,
      publish("Fix exports", "opened"),
      step,
      text("Ready."),
    ];
    const saved = replyParts(parts);
    expect(stepCount(parts, "run")).toBe(2);
    expect(saved.some((part) => part.type === "tool-openPullRequest")).toBe(false);
    expect(JSON.stringify(saved)).not.toContain("Full PR description");
    for (const input of [parts, saved]) {
      const visible = conversationSegments(input).filter((segment) => segment.type !== "data");
      expect(visible.map((segment) => segment.type)).toEqual(["run", "work", "part", "pull-request"]);
      expect(visible.at(-1)).toEqual({
        type: "pull-request",
        runId: "run",
        pull: { owner: "acme", repo: "web", title: "Fix exports", number: 7, status: "opened" },
      });
    }
  });

  it("keeps different PRs and later runs separate and shows the latest update once per run", () => {
    const parts = [
      activity("first", 10),
      step,
      publish("Original", "opened"),
      step,
      publish("Revised", "updated"),
      step,
      publish("Second PR", "opened", 8),
      step,
      text("Done."),
      activity("next", 20),
      step,
      publish("Final", "updated"),
    ];
    for (const input of [parts, replyParts(parts)]) {
      const visible = conversationSegments(input).filter((segment) => segment.type !== "data");
      expect(visible.map((segment) => segment.type)).toEqual([
        "run",
        "work",
        "part",
        "pull-request",
        "pull-request",
        "run",
        "pull-request",
      ]);
      expect(
        visible
          .filter((segment) => segment.type === "pull-request")
          .map(({ runId, pull }) => [runId, pull.number, pull.title, pull.status]),
      ).toEqual([
        ["first", 7, "Revised", "updated"],
        ["first", 8, "Second PR", "opened"],
        ["next", 7, "Final", "updated"],
      ]);
    }
  });

  it("keeps in-progress, failed and invalid results in the activity log only", () => {
    const base = publish("Fix", "opened");
    const parts = [
      activity("failed"),
      step,
      { ...base, state: "input-available", output: undefined },
      { ...base, state: "output-error", errorText: "Denied", output: undefined },
      { ...base, output: { status: "error", error: { message: "Denied" } } },
      { ...base, output: { status: "opened", number: 7, url: "https://other.example/acme/web/pull/7" } },
    ] as ChatPart[];
    expect(stepCount(parts, "failed")).toBe(4);
    for (const input of [parts, replyParts(parts)]) {
      expect(conversationSegments(input).some((segment) => segment.type === "pull-request")).toBe(false);
    }
  });
});
