import { createHash, randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import type { Prisma, PrismaClient } from "../generated/prisma/client.ts";
import type { PullState } from "../generated/prisma/enums.ts";
import type { PullRequestListItem } from "../lib/github/pull-request-review.ts";

type Pull = {
  number: number;
  title: string;
  state: PullState;
  ci: "SUCCESS" | "FAILURE" | "PENDING";
  review?: PullRequestListItem["reviewDecision"];
  conflict?: boolean;
};
type Example = {
  key: string;
  title: string;
  minutes: number;
  unread?: boolean;
  pinned?: boolean;
  prompt?: string;
  reply?: string;
  followUp?: { prompt: string; reply: string; test: string };
  test?: string;
  pulls?: Pull[];
  question?: boolean;
  interrupted?: "STOPPED" | "FAILED";
  sleeping?: boolean;
};

const examples: Example[] = [
  {
    key: "retry",
    title: "Prevent duplicate webhook deliveries",
    minutes: 4,
    pinned: true,
    unread: true,
    prompt:
      "Our customers sometimes receive the same webhook twice. Reproduce it, fix the retry path and open a PR.",
    reply:
      "Two workers could claim the same delivery before either recorded its attempt. I moved the claim into a single database update and added a test that races two workers.\n\nThe regression test passed locally. The API change is ready for review.",
    test: "delivery-retry",
    pulls: [
      {
        number: 418,
        title: "Claim webhook deliveries atomically",
        state: "OPEN",
        ci: "SUCCESS",
        review: "REVIEW_REQUIRED",
      },
    ],
    followUp: {
      prompt: "What if the worker crashes after taking the claim?",
      reply:
        "I added a 60-second lease to the claim. A second worker can recover the delivery once that lease expires. The new test kills the first worker mid-delivery and verifies that exactly one retry succeeds.",
      test: "delivery-recovery",
    },
  },
  {
    key: "export",
    title: "Stream large CSV exports",
    minutes: 9,
    unread: true,
    prompt: "Can you switch large exports to streaming? Keep the existing download format.",
    reply:
      "The export now writes 500 rows at a time. I kept the column order and quoting rules intact. The integration suite is running on the PR.",
    test: "csv-export",
    pulls: [{ number: 417, title: "Stream CSV rows in batches", state: "OPEN", ci: "FAILURE" }],
  },
  {
    key: "timezone",
    title: "Schedule weekly reports",
    minutes: 17,
    prompt: "Schedule the weekly usage report for Monday at 9am.",
    reply:
      "The scheduler supports both account and recipient time zones. They produce different delivery times for distributed teams.",
    question: true,
  },
  {
    key: "filter",
    title: "Keep search filters in the URL",
    minutes: 36,
    prompt: "Make filtered searches shareable and put up a draft while we decide on the URL format.",
    reply:
      "Filters now survive refresh, back navigation and shared links. I used repeated query parameters for multi-select fields and left the PR in draft.",
    test: "search-params",
    pulls: [
      { number: 416, title: "Persist search filters in query parameters", state: "DRAFT", ci: "PENDING" },
    ],
  },
  {
    key: "avatar",
    title: "Fix avatar flicker on sign-in",
    minutes: 65,
    prompt: "The avatar flashes the initials fallback for a moment on every page load. Can you fix it?",
    reply:
      "I reused the image URL from the initial session response. The account menu now renders the same avatar before and after hydration.",
    test: "avatar",
    pulls: [{ number: 414, title: "Hydrate the avatar from the session", state: "MERGED", ci: "SUCCESS" }],
  },
  {
    key: "pagination",
    title: "Paginate repository search",
    minutes: 170,
    prompt:
      "Split repository pagination into separate API and UI changes so they can be reviewed independently.",
    reply:
      "I split the work into two PRs. The API returns an opaque cursor, and the picker uses it to fetch the next page without losing the search term.",
    test: "repo-search",
    pulls: [
      { number: 412, title: "Return a cursor from repository search", state: "MERGED", ci: "SUCCESS" },
      {
        number: 413,
        title: "Load more results in the repository picker",
        state: "OPEN",
        ci: "SUCCESS",
        review: "CHANGES_REQUESTED",
      },
    ],
  },
  {
    key: "audit",
    title: "Trace slow workspace loads",
    minutes: 280,
    prompt: "What makes the workspace slow to load? Just investigate for now.",
    reply:
      "The activity query accounts for **740 ms of the 910 ms** initial load. It fetches every event, then keeps the first 25 in memory.\n\nMoving the limit into the query should cut the response size substantially. I left the code unchanged.",
  },
  {
    key: "refresh",
    title: "Refresh expired preview links",
    minutes: 520,
    prompt: "Show a refresh action when a preview URL expires.",
    reply:
      "Expired links now offer a refresh action. It requests a new link for the same preview port and preserves the path.",
    pulls: [
      {
        number: 409,
        title: "Offer refresh for expired previews",
        state: "OPEN",
        ci: "SUCCESS",
        conflict: true,
      },
    ],
  },
  {
    key: "tests",
    title: "Run the browser test suite",
    minutes: 1490,
    prompt: "Run the checkout tests in Chromium and tell me which tests fail.",
    interrupted: "FAILED",
  },
  {
    key: "cache",
    title: "Try a shared response cache",
    minutes: 1720,
    prompt: "Open an experiment for caching the public project list.",
    reply:
      "I put the cache behind a flag. It saves one query per request, but the extra invalidation step makes it a poor fit for this endpoint.",
    pulls: [{ number: 401, title: "Experiment with a shared project cache", state: "CLOSED", ci: "SUCCESS" }],
  },
  {
    key: "rename",
    title: "Rename the events package",
    minutes: 2340,
    prompt: "Rename events-core across the monorepo.",
    interrupted: "STOPPED",
  },
  { key: "sleep", title: "Explore the mobile navigation", minutes: 3300, sleeping: true },
  { key: "new", title: "Plan the next release", minutes: 4800 },
];

// Snapshots only. No GitHub sync, machine provisioning, billable usage or recoverable background work.
const repoFullName = "origin-demo/workspace";
const question = {
  questions: [
    {
      id: "timezone",
      header: "Time zone",
      question: "Which time zone should determine 9am?",
      allowFreeText: true,
      options: [
        { id: "account", label: "Workspace time zone" },
        { id: "recipient", label: "Each recipient’s local time" },
      ],
    },
  ],
};

function snapshot(pull: Pull, at: Date) {
  const checks = ["Lint", "TypeScript", "Unit tests", "Integration tests"].map((name, i) => {
    const state = i === 3 ? pull.ci : "SUCCESS";
    const pending = state === "PENDING";
    return {
      name,
      status: pending ? "IN_PROGRESS" : "COMPLETED",
      conclusion: pending ? null : state,
      url: null,
    };
  });
  return {
    ...pull,
    repoFullName,
    branch: `demo/pr-${pull.number}`,
    base: "main",
    url: `https://github.com/${repoFullName}/pull/${pull.number}`,
    headSha: createHash("sha1").update(pull.title).digest("hex"),
    checks,
    checkCount: checks.length,
    createdAt: at,
    syncedAt: at,
    updatedAt: at,
    unread: pull.state === "MERGED",
  };
}

async function addExample(tx: Prisma.TransactionClient, userId: string, id: string, item: Example) {
  const end = new Date(Date.now() - item.minutes * 60_000);
  const start = new Date(end.getTime() - (item.followUp ? 240_000 : 83_000));
  const pulls = item.pulls?.map((p) => snapshot(p, end)) ?? [];
  const threadId = randomUUID();
  await tx.project.create({
    data: {
      userId,
      id,
      title: item.title,
      createdAt: start,
      updatedAt: end,
      pinnedAt: item.pinned ? end : null,
      machineState: item.sleeping ? "SLEEPING" : "NONE",
      plan: item.test
        ? ["Reproduce the issue", "Implement the change", "Run regression tests", "Publish for review"].map(
            (title) => ({ title, status: "done" }),
          )
        : undefined,
      threads: { create: { id: threadId, kind: "MAIN", path: "", createdAt: start, updatedAt: end } },
      pullRequests: { create: pulls },
    },
  });
  if (item.prompt) {
    const first = { ...item, prompt: item.prompt, unread: !item.followUp && item.unread };
    await addTurn(tx, threadId, first, pulls, new Date(+start + 83_000), "opened");
  }
  if (item.followUp)
    await addTurn(tx, threadId, { ...item.followUp, unread: item.unread }, pulls, end, "updated");
}

type Turn = Pick<Example, "reply" | "test" | "question" | "interrupted" | "unread"> & { prompt: string };

async function addTurn(
  tx: Prisma.TransactionClient,
  threadId: string,
  item: Turn,
  pulls: ReturnType<typeof snapshot>[],
  end: Date,
  action: "opened" | "updated",
) {
  const start = new Date(+end - 83_000);
  const target = await tx.chatMessage.create({
    data: {
      threadId,
      role: "USER",
      parts: [{ type: "text", text: item.prompt }],
      createdAt: start,
      updatedAt: start,
      modelContext:
        "This is a sample conversation. The repository, commands and pull requests are fictional.",
    },
  });
  const runId = randomUUID();
  let responseMessageId: string | undefined;
  if (item.reply) {
    const steps: Prisma.InputJsonObject[] = [];
    if (item.test)
      steps.push({
        type: "tool-shell",
        toolCallId: randomUUID(),
        state: "output-available",
        input: { command: `pnpm test ${item.test}` },
        output: {
          exitCode: 0,
          timedOut: false,
          output: `PASS  tests/${item.test}.test.ts\nTests  6 passed (6)`,
        },
      });
    for (const pr of pulls)
      steps.push({
        type: "tool-openPullRequest",
        toolCallId: randomUUID(),
        state: "output-available",
        input: { repoPath: "/workspace", title: pr.title, body: item.reply, draft: pr.state === "DRAFT" },
        output: { repository: repoFullName, status: action, number: pr.number, url: pr.url },
      });
    const text = { type: "text", text: item.reply };
    const ask = { toolCallId: randomUUID(), input: question };
    const response = await tx.chatMessage.create({
      data: {
        threadId,
        role: "ASSISTANT",
        createdAt: end,
        updatedAt: end,
        parts: [
          {
            type: "data-activity",
            id: runId,
            data: { runId, startedAt: +start, finishedAt: +end, steps: steps.length },
          },
          ...steps.flatMap((step) => [{ type: "step-start" }, step]),
          { type: "step-start" },
          text,
          ...(item.question ? [{ type: "tool-requestUserInput", state: "input-available", ...ask }] : []),
        ],
        modelParts: [
          {
            role: "assistant",
            content: [
              text,
              ...(item.question ? [{ type: "tool-call", toolName: "requestUserInput", ...ask }] : []),
            ],
          },
        ],
      },
    });
    responseMessageId = response.id;
  }
  await tx.chatRun.create({
    data: {
      id: runId,
      threadId,
      requestId: `demo-${runId}`,
      targetMessageId: target.id,
      responseMessageId,
      status: item.interrupted ?? "COMMITTED",
      seen: !item.unread,
      needsInput: !!item.question,
      error:
        item.interrupted === "FAILED"
          ? "Chromium could not start. Install the browser before running the checkout suite."
          : null,
      createdAt: start,
      finishedAt: end,
      updatedAt: end,
    },
  });
}

export async function seedDemo(db: PrismaClient, email?: string, clear = false) {
  const users = await db.user.findMany({
    where: email ? { email: { equals: email, mode: "insensitive" } } : {},
    select: { id: true },
    take: 2,
  });
  if (!users.length)
    throw new Error(
      email ? "No account matches that email." : "Sign up in Origin first, then run pnpm demo.",
    );
  if (users.length !== 1) throw new Error("Choose one account with pnpm demo --email you@example.com");
  const userId = users[0].id;
  const entries = examples.map((item) => ({
    item,
    id:
      "demo" +
      createHash("sha256")
        .update(userId + ":" + item.key)
        .digest("hex")
        .slice(0, 24),
  }));
  return db.$transaction(
    async (tx) => {
      const where = { userId, id: { in: entries.map((entry) => entry.id) } };
      if (clear) {
        const result = await tx.project.deleteMany({
          where: {
            ...where,
            machineState: { in: ["NONE", "SLEEPING"] },
            assets: { none: {} },
            threads: { every: { kind: "MAIN", runs: { every: { requestId: { startsWith: "demo-" } } } } },
          },
        });
        return result.count;
      }
      const existing = await tx.project.findMany({ where, select: { id: true } });
      const missing = entries.filter((entry) => !existing.some((row) => row.id === entry.id));
      for (const { item, id } of missing) await addExample(tx, userId, id, item);
      return missing.length;
    },
    { timeout: 15_000 },
  );
}

if (process.argv[1] === import.meta.filename) {
  const { values } = parseArgs({ options: { email: { type: "string" }, clear: { type: "boolean" } } });
  if (!process.env.DATABASE_URL) throw new Error("Set DATABASE_URL in .env.local first.");
  const url = new URL(process.env.DATABASE_URL);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    throw new Error("Demo data is for local PostgreSQL only.");
  const { default: prisma } = await import("../lib/prisma.ts");
  try {
    const count = await seedDemo(prisma, values.email, values.clear);
    console.log(`${values.clear ? "Removed" : "Added"} ${count} demo sessions. Refresh Origin.`);
  } catch (error) {
    const code = error instanceof Error && "code" in error ? String(error.code) : "";
    if (["P2021", "P2022"].includes(code))
      console.error("Apply the schema with pnpm exec prisma migrate deploy, then try again.");
    else if (["P1001", "EPERM", "ECONNREFUSED"].includes(code))
      console.error(`Cannot connect to local PostgreSQL (${code}).`);
    else console.error(error instanceof Error ? error.message : "Could not seed demo sessions.");
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}
