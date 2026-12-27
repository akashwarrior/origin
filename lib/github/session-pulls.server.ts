import "server-only";

import { setTimeout as delay } from "node:timers/promises";
import { after } from "next/server";
import type { Prisma } from "@/generated/prisma/client";
import prisma from "@/lib/prisma";
import { userToken } from "./app.server";
import { githubGraphql } from "./client.server";
import { graphPullState } from "./pull-state";
import { parseCheck, type CheckContext } from "./checks";
import type { PullRequestListItem } from "./pull-request-review";

// Only the head commit is relevant. Avoid loading diffs, comments and commit history.
const QUERY = `query SessionPull($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      title state isDraft headRefOid reviewDecision mergeable
      latestReviews(first: 50) { nodes { state } }
      commits(last: 1) { nodes { commit {
        statusCheckRollup {
          state
          contexts(first: 100) {
            totalCount nodes {
              __typename
              ... on CheckRun { name status conclusion detailsUrl }
              ... on StatusContext { context state targetUrl }
            }
          }
        }
      } } }
    }
  }
}`;

type Snapshot = {
  title: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  isDraft: boolean;
  headRefOid: string;
  latestReviews: { nodes: Array<{ state: string }> };
  reviewDecision: PullRequestListItem["reviewDecision"];
  mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  commits: {
    nodes: Array<{
      commit: {
        statusCheckRollup: null | {
          state: PullRequestListItem["checkState"];
          contexts: { totalCount: number; nodes: CheckContext[] };
        };
      };
    }>;
  };
};

export function pullSnapshot(pull: Snapshot) {
  const rollup = pull.commits.nodes[0]?.commit.statusCheckRollup;
  const active = pull.state === "OPEN";
  const verdicts = new Set(pull.latestReviews.nodes.map((review) => review.state));
  const review =
    pull.reviewDecision ??
    (verdicts.has("CHANGES_REQUESTED") ? "CHANGES_REQUESTED" : verdicts.has("APPROVED") ? "APPROVED" : null);
  return {
    title: pull.title,
    state: graphPullState(pull),
    headSha: pull.headRefOid,
    review: active ? review : null,
    conflict: active && pull.mergeable === "CONFLICTING",
    ci: rollup?.state ?? null,
    checkCount: rollup?.contexts.totalCount ?? 0,
    checks: rollup?.contexts.nodes.map(parseCheck) ?? [],
  };
}

const minute = 60_000;
async function refresh(id: string, due: Date) {
  // Claim with a lease. A webhook or a newer publish during this request changes the due date,
  // invalidating this write. Interrupted work becomes eligible again after the lease expires.
  const lease = new Date(Date.now() + 2 * minute);
  const claimed = await prisma.sessionPullRequest.updateMany({
    where: { id, nextSyncAt: due },
    data: { nextSyncAt: lease },
  });
  if (!claimed.count) return;
  const row = await prisma.sessionPullRequest.findUnique({
    where: { id },
    select: {
      project: { select: { userId: true } },
      repoFullName: true,
      number: true,
      nextSyncAt: true,
      syncedAt: true,
      createdAt: true,
      headSha: true,
      state: true,
      review: true,
      conflict: true,
      ci: true,
    },
  });
  if (!row || row.nextSyncAt?.getTime() !== lease.getTime()) return;
  const [owner, repo] = row.repoFullName.split("/");
  const where = { id, nextSyncAt: lease };
  try {
    const token = await userToken(row.project.userId);
    const data = await githubGraphql<{ repository: { pullRequest: Snapshot | null } | null }>(token, QUERY, {
      owner,
      repo,
      number: row.number,
    });
    const pr = data.repository?.pullRequest;
    if (!pr) throw new Error("Pull request unavailable");
    const snapshot = pullSnapshot(pr);
    const changed =
      row.state !== snapshot.state ||
      row.review !== snapshot.review ||
      row.conflict !== snapshot.conflict ||
      (row.ci !== snapshot.ci && ["SUCCESS", "ERROR", "FAILURE"].includes(snapshot.ci ?? ""));
    const now = Date.now();
    const young = now - row.createdAt.getTime() < 30 * minute;
    // Allow new commits time to register checks, including repos that never run CI.
    const firstRead = !row.syncedAt || row.headSha !== snapshot.headSha;
    const pending = snapshot.ci === "PENDING" || snapshot.ci === "EXPECTED";
    const recheck = (firstRead && !snapshot.ci) || pr.mergeable === "UNKNOWN" || pending;
    const interval = recheck && (firstRead || young) ? 30_000 : recheck ? 5 * minute : 60 * minute;
    await prisma.sessionPullRequest.updateMany({
      where,
      data: {
        ...snapshot,
        syncedAt: new Date(now),
        ...(changed && { unread: true }),
        nextSyncAt: pr.state === "OPEN" ? new Date(now + interval) : null,
      },
    });
  } catch {
    // Missing permissions and temporary provider failures must never be interpreted as a closed PR.
    await prisma.sessionPullRequest.updateMany({
      where,
      data: { nextSyncAt: new Date(Date.now() + 10 * minute) },
    });
  }
}

/** Bounded batches of due work, shared across Node processes through the database. */
export async function syncDuePulls(target: Prisma.SessionPullRequestWhereInput = {}) {
  const rows = await prisma.sessionPullRequest.findMany({
    where: { ...target, nextSyncAt: { lte: new Date() } },
    take: 12,
    orderBy: { nextSyncAt: "asc" },
    select: { id: true, nextSyncAt: true },
  });
  for (let i = 0; i < rows.length; i += 3) {
    await Promise.all(rows.slice(i, i + 3).map((row) => refresh(row.id, row.nextSyncAt!)));
  }
}

export async function schedulePulls(repo: string, target: Prisma.SessionPullRequestWhereInput) {
  const where: Prisma.SessionPullRequestWhereInput = {
    ...target,
    repoFullName: { equals: repo, mode: "insensitive" },
  };
  const delayMs = 1500;
  const { count } = await prisma.sessionPullRequest.updateMany({
    where,
    data: { nextSyncAt: new Date(Date.now() + delayMs) },
  });
  if (count && process.env.VERCEL === "1") {
    after(async () => {
      await delay(delayMs);
      await syncDuePulls(where);
    });
  }
}
