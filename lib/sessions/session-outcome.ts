import { isOpenPull } from "@/lib/github/pull-state";
import type { ChatRunStatus, ThreadStatus } from "@/generated/prisma/enums";
import type { PullSummary, SessionStatus } from "./session-types";

export function pullAttention(pull: PullSummary) {
  if (!isOpenPull(pull.state)) {
    return null;
  }
  if (pull.conflict) {
    return "Merge conflicts";
  }
  if (pull.review === "CHANGES_REQUESTED") {
    return "Changes requested";
  }
  if (pull.ci === "FAILURE" || pull.ci === "ERROR") {
    return "Checks failed";
  }
  return null;
}

export function pullDescription(pull: PullSummary) {
  if (pull.state === "MERGED") {
    return "Merged";
  }
  if (pull.state === "CLOSED") {
    return "Closed";
  }
  return [
    pull.state === "DRAFT" ? "Draft" : "Open",
    pull.conflict && "Merge conflicts",
    pull.review === "CHANGES_REQUESTED" && "Changes requested",
    pull.review === "APPROVED" && "Approved",
    pull.review === "REVIEW_REQUIRED" && "Review required",
    pull.ci &&
      (pull.ci === "SUCCESS"
        ? "Checks passed"
        : ["PENDING", "EXPECTED"].includes(pull.ci)
          ? "Checks pending"
          : "Checks failed"),
  ]
    .filter(Boolean)
    .join(" · ");
}

function priority(pull: PullSummary) {
  if (pullAttention(pull)) {
    return 5;
  }
  if (pull.state === "OPEN") {
    return 4;
  }
  if (pull.state === "DRAFT") {
    return 3;
  }
  return pull.state === "MERGED" ? 2 : 1;
}

/** Most recent first. Keep the first on ties. */
export function featuredPull(pulls: PullSummary[]) {
  return pulls.reduce<PullSummary | null>(
    (best, pull) => (!best || priority(pull) > priority(best) ? pull : best),
    null,
  );
}

export function sessionOutcome(input: {
  run?: { status: ChatRunStatus; needsInput: boolean; leaseExpiresAt: Date | null };
  thread?: ThreadStatus;
  subagents: number;
  machine: string;
  pull: PullSummary | null;
}): SessionStatus {
  const { run, thread, subagents, machine, pull } = input;
  if (subagents || (run?.status === "RUNNING" && run.leaseExpiresAt && run.leaseExpiresAt > new Date())) {
    return "working";
  }
  if (thread === "QUEUED") {
    return "queued";
  }
  if (run?.needsInput) {
    return "awaiting";
  }
  if (run?.status === "FAILED" || machine === "FAILED" || machine === "MISSING") {
    return "failed";
  }
  if (pull) {
    if (pullAttention(pull)) {
      return "pr-attention";
    }
    if (pull.state === "OPEN") {
      return "pr-open";
    }
    if (pull.state === "DRAFT") {
      return "pr-draft";
    }
    return pull.state === "MERGED" ? "pr-merged" : "pr-closed";
  }
  if (run?.status === "COMMITTED") {
    return "completed";
  }
  if (run?.status === "STOPPED") {
    return "stopped";
  }
  if (machine === "SLEEPING" || machine === "ARCHIVED") {
    return "sleeping";
  }
  return run ? "failed" : "new";
}
