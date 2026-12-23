import { expect, it } from "vitest";
import type { PullSummary } from "./session-types";
import { featuredPull, pullDescription, sessionOutcome } from "./session-outcome";

const idle = { machine: "SLEEPING", subagents: 0, pull: null };
const committed = { status: "COMMITTED" as const, needsInput: false, leaseExpiresAt: null };
const open: PullSummary = {
  state: "OPEN",
  repoFullName: "acme/web",
  number: 1,
  review: null,
  ci: null,
  conflict: false,
};

it("separates agent outcomes from machine sleep", () => {
  expect(sessionOutcome(idle)).toBe("sleeping");
  expect(sessionOutcome({ ...idle, machine: "NONE" })).toBe("new");
  expect(sessionOutcome({ ...idle, run: committed })).toBe("completed");
  expect(sessionOutcome({ ...idle, run: { ...committed, status: "STOPPED" } })).toBe("stopped");
  expect(sessionOutcome({ ...idle, run: { ...committed, status: "FAILED" } })).toBe("failed");
  expect(sessionOutcome({ ...idle, machine: "FAILED" })).toBe("failed");
});

it("prioritizes active work, questions and failures over a previous pull request", () => {
  const waiting = { ...idle, pull: open, run: { ...committed, needsInput: true } };
  expect(sessionOutcome(waiting)).toBe("awaiting");
  expect(sessionOutcome({ ...waiting, thread: "QUEUED" })).toBe("queued");
  expect(sessionOutcome({ ...waiting, subagents: 2 })).toBe("working");
  expect(
    sessionOutcome({
      ...waiting,
      run: { ...committed, status: "RUNNING", leaseExpiresAt: new Date(Date.now() + 60000) },
    }),
  ).toBe("working");
  expect(sessionOutcome({ ...waiting, run: { ...committed, status: "FAILED" } })).toBe("failed");
});

it("selects the most actionable PR with newest first on ties", () => {
  const draft = { ...open, number: 2, state: "DRAFT" as const };
  const merged = { ...open, number: 3, state: "MERGED" as const, ci: "FAILURE" };
  const closed = { ...merged, number: 4, state: "CLOSED" as const };
  expect(featuredPull([])).toBeNull();
  expect(featuredPull([closed, merged, draft, open])).toBe(open);
  expect(featuredPull([merged, closed])).toBe(merged);
  expect(featuredPull([draft, merged])).toBe(draft);
  expect(featuredPull([open, { ...open, number: 8 }])).toBe(open);
  expect(
    [open, draft, merged, closed].map((pull) => sessionOutcome({ ...idle, run: committed, pull })),
  ).toEqual(["pr-open", "pr-draft", "pr-merged", "pr-closed"]);
  for (const cause of [
    { conflict: true },
    { review: "CHANGES_REQUESTED" },
    { ci: "ERROR" },
    { ci: "FAILURE" },
  ]) {
    const attention = { ...draft, ...cause };
    expect(featuredPull([open, merged, attention])).toBe(attention);
    expect(sessionOutcome({ ...idle, pull: attention })).toBe("pr-attention");
  }
  expect(pullDescription(merged)).toBe("Merged");
  expect(pullDescription({ ...open, review: "APPROVED", ci: "SUCCESS" })).toBe(
    "Open · Approved · Checks passed",
  );
});
