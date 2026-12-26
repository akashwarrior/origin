import "server-only";

import { HttpError } from "@/lib/http.server";

import { graphPullState, restPullState } from "./pull-state";
import { parseCheck, type CheckContext } from "./checks";
import { userToken } from "./app.server";
import { github, githubGraphql } from "./client.server";
import { MAX_GITHUB_FILE_PAGES, PR_FILES_PER_PAGE } from "./pull-request-review";
import type {
  ConversationComment,
  ConversationReview,
  ConversationVerdict,
  GitHubActor,
  InlineCommentInput,
  MergeMethod,
  PendingReview,
  PullRequestActivity,
  PullRequestCommit,
  PullRequestFile,
  PullRequestFilesPayload,
  PullRequestListItem,
  PullRequestListPage,
  PullRequestRef,
  PullRequestSummary,
  ReviewEvent,
  ReviewThread,
} from "./pull-request-review";

const SEGMENT = /^[A-Za-z0-9._-]+$/;
const OWNER_SEGMENT = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;

export function parsePullRefParams(params: { owner: string; repo: string; number: string }): PullRequestRef {
  const num = Number(params.number);
  if (!OWNER_SEGMENT.test(params.owner) || !SEGMENT.test(params.repo) || !Number.isInteger(num) || num <= 0) {
    throw new HttpError(400, "Invalid pull request reference");
  }
  return { owner: params.owner, repo: params.repo, number: num };
}

function pullPath(ref: PullRequestRef, suffix = "") {
  return `/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}/pulls/${ref.number}${suffix}`;
}

function encodeFilePath(path: string) {
  return path.split("/").map(encodeURIComponent).join("/");
}

const SEARCH_PULLS_QUERY = `
query($q: String!, $after: String) {
  search(query: $q, type: ISSUE, first: 40, after: $after) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes {
      __typename
      ... on PullRequest {
        number
        title
        state
        isDraft
        updatedAt
        additions
        deletions
        headRefName
        reviewDecision
        author { login }
        repository { name owner { login } }
        commits(last: 1) {
          nodes {
            commit {
              statusCheckRollup { state }
            }
          }
        }
      }
    }
  }
}`;

type RawSearchNode = {
  __typename?: string;
  number: number;
  title: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  isDraft: boolean;
  updatedAt: string;
  additions: number;
  deletions: number;
  headRefName: string;
  reviewDecision: PullRequestListItem["reviewDecision"];
  author: PullRequestListItem["author"];
  repository: { name: string; owner: { login: string } };
  commits: {
    nodes: Array<{ commit: { statusCheckRollup: { state: PullRequestListItem["checkState"] } | null } }>;
  };
};

/** Lists pull requests across the user's connected repositories (or one chosen repository). */
export async function listPullRequests(
  userId: string,
  repos: string[],
  state: "open" | "closed",
  cursor: string | undefined,
  signal: AbortSignal,
): Promise<PullRequestListPage> {
  const terms = ["is:pr", `is:${state}`, ...repos.map((repo) => `repo:${repo}`)];
  const data = await githubGraphql<{
    search: { nodes: Array<RawSearchNode | Record<string, never>>; issueCount: number; pageInfo: PageInfo };
  }>(await userToken(userId), SEARCH_PULLS_QUERY, { q: terms.join(" "), after: cursor }, signal);

  const pulls = data.search.nodes
    .filter((node): node is RawSearchNode => node.__typename === "PullRequest")
    .map((node) => ({
      owner: node.repository.owner.login,
      repo: node.repository.name,
      number: node.number,
      title: node.title,
      state: graphPullState(node),
      author: node.author,
      headRef: node.headRefName,
      additions: node.additions,
      deletions: node.deletions,
      reviewDecision: node.reviewDecision,
      checkState: node.commits.nodes[0]?.commit.statusCheckRollup?.state ?? null,
      updatedAt: node.updatedAt,
    }));
  const { issueCount, pageInfo } = data.search;
  return { pulls, total: issueCount, nextCursor: pageInfo.hasNextPage ? pageInfo.endCursor : null };
}

type RawRestPull = {
  number: number;
  title: string;
  body: string | null;
  state: string;
  draft?: boolean;
  html_url: string;
  created_at: string;
  updated_at: string;
  merged_at: string | null;
  commits: number;
  changed_files: number;
  additions: number;
  deletions: number;
  comments: number;
  review_comments: number;
  user: { login: string; avatar_url: string } | null;
  assignees?: Array<{ login: string; avatar_url: string }>;
  labels?: Array<{ name?: string; color?: string }>;
  base: {
    ref: string;
    sha: string;
    repo: { full_name: string; name: string; html_url: string; owner: { login: string } };
  };
  head: {
    ref: string;
    sha: string;
    repo: { full_name: string } | null;
  };
};

/** Fast single REST call for PR header, title, branches, description, labels and stats. */
export async function getPullRequestSummary(
  userId: string,
  ref: PullRequestRef,
): Promise<PullRequestSummary> {
  const token = await userToken(userId);
  const { data: pr } = await github<RawRestPull>(token, pullPath(ref));
  return {
    repository: {
      owner: pr.base.repo.owner.login,
      name: pr.base.repo.name,
      fullName: pr.base.repo.full_name,
      url: pr.base.repo.html_url,
    },
    number: pr.number,
    title: pr.title,
    body: pr.body ?? "",
    state: restPullState(pr),
    author: pr.user ? { login: pr.user.login, avatarUrl: pr.user.avatar_url } : null,
    base: { ref: pr.base.ref, sha: pr.base.sha },
    head: { ref: pr.head.ref, sha: pr.head.sha, repoFullName: pr.head.repo?.full_name ?? null },
    stats: {
      commits: pr.commits,
      changedFiles: pr.changed_files,
      additions: pr.additions,
      deletions: pr.deletions,
      comments: pr.comments,
      reviewComments: pr.review_comments,
    },
    assignees: (pr.assignees ?? []).map((a) => ({ login: a.login, avatarUrl: a.avatar_url })),
    labels: (pr.labels ?? [])
      .filter((l): l is { name: string; color?: string } => Boolean(l.name))
      .map((l) => ({ name: l.name, color: l.color ?? "6e7681" })),
    createdAt: pr.created_at,
    updatedAt: pr.updated_at,
    mergedAt: pr.merged_at,
    githubUrl: pr.html_url,
  };
}

const COMMENT_FIELDS = `pageInfo { hasNextPage endCursor }
  nodes { fullDatabaseId body state createdAt url author { login avatarUrl } }`;
const THREAD_FIELDS = `pageInfo { hasNextPage endCursor }
  nodes {
    id isResolved isOutdated viewerCanResolve viewerCanUnresolve viewerCanReply path line startLine diffSide
    comments(first: 20) { ${COMMENT_FIELDS} }
  }`;
const VIEWED_FIELDS = "pageInfo { hasNextPage endCursor } nodes { path viewerViewedState }";

const CHECK_FIELDS = `pageInfo { hasNextPage endCursor }
  nodes {
    __typename
    ... on CheckRun { name status conclusion detailsUrl }
    ... on StatusContext { context state targetUrl }
  }`;

const PR_ACTIVITY_QUERY = `
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      id
      mergeable
      mergeStateStatus
      viewerCanUpdate
      reviewRequests(first: 20) {
        nodes {
          requestedReviewer {
            ... on User { login avatarUrl }
          }
        }
      }
      latestReviews(first: 30) {
        nodes {
          state
          author { login avatarUrl }
        }
      }
      commits(last: 50) {
        nodes {
          url
          commit {
            oid
            abbreviatedOid
            messageHeadline
            committedDate
            author { name user { login avatarUrl } }
          }
        }
      }
      head: commits(last: 1) {
        nodes { commit { statusCheckRollup { id contexts(first: 100) { ${CHECK_FIELDS} } } } }
      }
      pending: reviews(first: 100, states: [PENDING]) {
        nodes { id viewerDidAuthor comments(first: 1) { totalCount } }
      }
      comments(last: 50) {
        pageInfo { hasPreviousPage }
        nodes {
          id
          fullDatabaseId
          body
          createdAt
          url
          author { login avatarUrl }
        }
      }
      reviews(last: 50) {
        pageInfo { hasPreviousPage }
        nodes {
          id
          fullDatabaseId
          state
          body
          submittedAt
          url
          author { __typename login avatarUrl }
          comments(first: 1) { totalCount }
        }
      }
      reviewThreads(first: 50) { ${THREAD_FIELDS} }
      files(first: 100) { ${VIEWED_FIELDS} }
    }
  }
}`;

type PageInfo = { hasNextPage: boolean; endCursor: string | null };

async function collectPages<T>(
  token: string,
  id: string,
  type: "PullRequest" | "PullRequestReviewThread" | "StatusCheckRollup",
  field: "reviewThreads" | "files" | "comments" | "contexts",
  first: { pageInfo: PageInfo; nodes: T[] },
) {
  const fields = {
    reviewThreads: THREAD_FIELDS,
    files: VIEWED_FIELDS,
    comments: COMMENT_FIELDS,
    contexts: CHECK_FIELDS,
  }[field];
  const query = `query($id: ID!, $after: String!) {
    node(id: $id) {
      ... on ${type} {
        page: ${field}(first: 100, after: $after) { ${fields} }
      }
    }
  }`;
  let info = first.pageInfo;
  while (info.hasNextPage) {
    const after = info.endCursor;
    if (!after) throw new HttpError(502, "GitHub did not provide a page cursor.");
    const { node } = await githubGraphql<{ node: { page: typeof first } | null }>(token, query, {
      id,
      after,
    });
    if (!node?.page || node.page.pageInfo.endCursor === after) {
      throw new HttpError(502, "GitHub could not load the next page of review activity.");
    }
    first.nodes.push(...node.page.nodes);
    info = node.page.pageInfo;
  }
}

type RawPrActivityData = {
  repository: {
    pullRequest: {
      id: string;
      mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
      mergeStateStatus: string;
      viewerCanUpdate: boolean;
      reviewRequests: { nodes: Array<{ requestedReviewer: GitHubActor | null }> };
      latestReviews: { nodes: Array<{ state: string; author: GitHubActor | null }> };
      commits: {
        nodes: Array<{
          url: string;
          commit: {
            oid: string;
            abbreviatedOid: string;
            messageHeadline: string;
            committedDate: string;
            author: { name: string | null; user: GitHubActor | null } | null;
          };
        }>;
      };
      head: {
        nodes: Array<{
          commit: {
            statusCheckRollup: {
              id: string;
              contexts: { pageInfo: PageInfo; nodes: CheckContext[] };
            } | null;
          };
        }>;
      };
      pending: { nodes: Array<{ id: string; viewerDidAuthor: boolean; comments: { totalCount: number } }> };
      comments: {
        pageInfo: { hasPreviousPage: boolean };
        nodes: Array<{
          id: string;
          fullDatabaseId: string | number | null;
          body: string;
          createdAt: string;
          url: string;
          author: GitHubActor | null;
        }>;
      };
      reviews: {
        pageInfo: { hasPreviousPage: boolean };
        nodes: Array<{
          id: string;
          fullDatabaseId: string | number | null;
          state: string;
          body: string;
          submittedAt: string | null;
          url: string;
          author: (GitHubActor & { __typename?: string }) | null;
          comments: { totalCount: number };
        }>;
      };
      reviewThreads: {
        pageInfo: PageInfo;
        nodes: Array<{
          id: string;
          isResolved: boolean;
          isOutdated: boolean;
          viewerCanResolve: boolean;
          viewerCanUnresolve: boolean;
          viewerCanReply: boolean;
          path: string;
          line: number | null;
          startLine: number | null;
          diffSide: string | null;
          comments: {
            pageInfo: PageInfo;
            nodes: Array<{
              fullDatabaseId: string | number | null;
              body: string;
              state: string | null;
              createdAt: string;
              url: string;
              author: GitHubActor | null;
            }>;
          };
        }>;
      };
      files: { pageInfo: PageInfo; nodes: Array<{ path: string; viewerViewedState: string }> };
    } | null;
  } | null;
};

const VERDICTS: Record<string, ConversationVerdict> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes-requested",
  COMMENTED: "commented",
  DISMISSED: "dismissed",
};

/** Reads reviewers, CI checks, commits, discussion comments, reviews, inline threads, pending review & viewed files. */
export async function getPullRequestActivity(
  userId: string,
  ref: PullRequestRef,
): Promise<PullRequestActivity> {
  const token = await userToken(userId);
  const data = await githubGraphql<RawPrActivityData>(token, PR_ACTIVITY_QUERY, {
    owner: ref.owner,
    name: ref.repo,
    number: ref.number,
  });
  const pr = data.repository?.pullRequest;
  if (!pr) throw new HttpError(404, "Pull request not found");

  const rollup = pr.head.nodes[0]?.commit.statusCheckRollup;
  await Promise.all([
    rollup && collectPages(token, rollup.id, "StatusCheckRollup", "contexts", rollup.contexts),
    collectPages(token, pr.id, "PullRequest", "reviewThreads", pr.reviewThreads),
    collectPages(token, pr.id, "PullRequest", "files", pr.files),
  ]);
  for (const thread of pr.reviewThreads.nodes) {
    await collectPages(token, thread.id, "PullRequestReviewThread", "comments", thread.comments);
  }

  const reviewersMap = new Map<
    string,
    GitHubActor & { state: PullRequestActivity["reviewers"][number]["state"] }
  >();
  for (const rev of pr.latestReviews.nodes) {
    if (!rev.author) continue;
    const state =
      rev.state === "APPROVED"
        ? "APPROVED"
        : rev.state === "CHANGES_REQUESTED"
          ? "CHANGES_REQUESTED"
          : "COMMENTED";
    reviewersMap.set(rev.author.login, { ...rev.author, state });
  }
  for (const req of pr.reviewRequests.nodes) {
    const actor = req.requestedReviewer;
    if (actor?.login && !reviewersMap.has(actor.login)) {
      reviewersMap.set(actor.login, { ...actor, state: "PENDING" });
    }
  }

  const checks = rollup?.contexts.nodes.map(parseCheck) ?? [];

  const commits: PullRequestCommit[] = pr.commits.nodes.map((node) => ({
    sha: node.commit.oid,
    shortSha: node.commit.abbreviatedOid,
    messageHeadline: node.commit.messageHeadline,
    committedDate: node.commit.committedDate,
    author: node.commit.author?.user ?? null,
    authorName: node.commit.author?.name ?? null,
    url: node.url,
  }));

  const comments: ConversationComment[] = pr.comments.nodes.map((c) => ({
    id: c.fullDatabaseId != null ? String(c.fullDatabaseId) : c.id,
    author: c.author,
    body: c.body,
    createdAt: c.createdAt,
    githubUrl: c.url,
  }));

  const pending = pr.pending.nodes.find((review) => review.viewerDidAuthor);
  const pendingReview: PendingReview = {
    pendingId: pending?.id ?? null,
    commentCount: pending?.comments.totalCount ?? 0,
  };
  const reviews: ConversationReview[] = [];
  for (const r of pr.reviews.nodes) {
    const verdict = VERDICTS[r.state];
    if (!verdict || !r.submittedAt) continue;
    if (verdict === "commented" && !r.body.trim() && r.comments.totalCount === 0) continue;
    reviews.push({
      id: r.fullDatabaseId != null ? String(r.fullDatabaseId) : r.id,
      author: r.author ? { login: r.author.login, avatarUrl: r.author.avatarUrl } : null,
      isBot: r.author?.__typename === "Bot",
      verdict,
      body: r.body,
      submittedAt: r.submittedAt,
      githubUrl: r.url,
      commentCount: r.comments.totalCount,
    });
  }

  const threads: ReviewThread[] = pr.reviewThreads.nodes.map((t) => ({
    id: t.id,
    path: t.path,
    line: t.line,
    side: t.diffSide === "LEFT" ? "deletions" : "additions",
    startLine: t.startLine ?? null,
    isResolved: t.isResolved,
    isOutdated: t.isOutdated,
    viewerCanResolve: t.viewerCanResolve,
    viewerCanUnresolve: t.viewerCanUnresolve,
    viewerCanReply: t.viewerCanReply,
    comments: t.comments.nodes.map((c) => ({
      id: c.fullDatabaseId != null ? String(c.fullDatabaseId) : "",
      body: c.body,
      author: c.author,
      createdAt: c.createdAt,
      githubUrl: c.url,
      pending: c.state === "PENDING",
    })),
  }));

  return {
    id: pr.id,
    hasEarlierDiscussion: pr.comments.pageInfo.hasPreviousPage || pr.reviews.pageInfo.hasPreviousPage,
    mergeable: pr.mergeable,
    mergeStateStatus: pr.mergeStateStatus,
    viewerCanUpdate: pr.viewerCanUpdate,
    reviewers: [...reviewersMap.values()],
    checks,
    comments,
    reviews,
    commits,
    threads,
    pendingReview,
    viewedFiles: pr.files.nodes.filter((f) => f.viewerViewedState === "VIEWED").map((f) => f.path),
  };
}

type RawFile = {
  sha: string;
  filename: string;
  previous_filename?: string;
  status: string;
  additions: number;
  deletions: number;
  changes: number;
  patch?: string;
  blob_url?: string | null;
};

function parseLinkPage(linkHeader: string | null, rel: "next" | "last") {
  const match = linkHeader?.match(new RegExp(`[?&]page=(\\d+)(?:&[^>]*)?>;\\s*rel="${rel}"`));
  return match ? Number(match[1]) : null;
}

function normalizeFileStatus(status: string): PullRequestFile["status"] {
  if (status === "removed") return "deleted";
  if (status === "added" || status === "modified" || status === "renamed" || status === "copied")
    return status;
  return "unknown";
}

const MAX_INLINE_PATCH_CHARS = 80_000;

/** Fetches a contiguous range of PR file pages (100 files/page) concurrently so all files load fast. */
export async function getPullRequestFiles(
  userId: string,
  ref: PullRequestRef,
  revision: { base: string; head: string },
  fromPage = 1,
  toPage = fromPage,
): Promise<PullRequestFilesPayload> {
  const token = await userToken(userId);
  const start = Math.max(1, Math.min(fromPage, MAX_GITHUB_FILE_PAGES));
  const end = Math.max(start, Math.min(toPage, MAX_GITHUB_FILE_PAGES));

  const responses = await Promise.all(
    Array.from({ length: end - start + 1 }, (_, i) =>
      github<RawFile[]>(token, pullPath(ref, `/files?per_page=${PR_FILES_PER_PAGE}&page=${start + i}`)),
    ),
  );

  // GitHub's REST file pages are mutable. Verify both refs after the reads,
  // before a page can enter a cache keyed by an earlier revision.
  const { repository } = await githubGraphql<{
    repository: { pullRequest: { baseRefOid: string; headRefOid: string } | null } | null;
  }>(
    token,
    `query($owner: String!, $repo: String!, $number: Int!) {
    repository(owner: $owner, name: $repo) {
      pullRequest(number: $number) { baseRefOid headRefOid }
    }
  }`,
    ref,
  );
  const pull = repository?.pullRequest;
  if (!pull) throw new HttpError(404, "Pull request not found");
  if (pull.baseRefOid !== revision.base || pull.headRefOid !== revision.head) {
    throw new HttpError(409, "The pull request changed while loading files.");
  }

  const lastResponse = responses.at(-1);
  const firstLink = responses[0]?.headers.get("link") ?? null;
  const lastLink = lastResponse?.headers.get("link") ?? null;
  const lastPage = parseLinkPage(lastLink, "last") ?? parseLinkPage(firstLink, "last");
  const next = parseLinkPage(lastLink, "next");
  const nextPage = next && next > end && next <= MAX_GITHUB_FILE_PAGES ? next : null;

  const files: PullRequestFile[] = [];
  const patches: Record<string, string> = Object.create(null);
  for (const response of responses) {
    for (const file of response.data) {
      const inlinePatch = file.patch && file.patch.length <= MAX_INLINE_PATCH_CHARS ? file.patch : undefined;
      if (inlinePatch) patches[file.filename] = inlinePatch;
      files.push({
        path: file.filename,
        previousPath: file.previous_filename ?? null,
        sha: file.sha,
        status: normalizeFileStatus(file.status),
        additions: file.additions,
        deletions: file.deletions,
        changes: file.changes,
        renderability: inlinePatch ? "patch" : "binary-or-large",
        githubUrl: file.blob_url ?? `https://github.com/${ref.owner}/${ref.repo}/pull/${ref.number}/files`,
      });
    }
  }
  return { files, patches, page: end, nextPage, lastPage };
}

/** Reads a file's UTF-8 content at a specific commit SHA from GitHub (for expanding diff context & PR chat). */
export async function getPullRequestFileContent(
  userId: string,
  ref: PullRequestRef,
  filePath: string,
  sha: string,
): Promise<string | null> {
  const token = await userToken(userId);
  try {
    const { data } = await github<{ content?: string; encoding?: string } | unknown[]>(
      token,
      `/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}/contents/${encodeFilePath(filePath)}?ref=${encodeURIComponent(sha)}`,
    );
    if (Array.isArray(data) || data.encoding !== "base64" || typeof data.content !== "string") return null;
    return Buffer.from(data.content, "base64").toString("utf8");
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) return null;
    throw error;
  }
}

/* ---- Mutations ---- */

async function getPullRequestNodeId(token: string, ref: PullRequestRef): Promise<string> {
  const data = await githubGraphql<{ repository: { pullRequest: { id: string } | null } | null }>(
    token,
    `query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { id } } }`,
    { owner: ref.owner, name: ref.repo, number: ref.number },
  );
  const id = data.repository?.pullRequest?.id;
  if (!id) throw new HttpError(404, "Pull request not found");
  return id;
}

async function getReviewState(token: string, ref: PullRequestRef) {
  const data = await githubGraphql<{
    repository: {
      pullRequest: {
        id: string;
        headRefOid: string;
        reviews: { nodes: Array<{ id: string; viewerDidAuthor: boolean; commit: { oid: string } | null }> };
      } | null;
    } | null;
  }>(
    token,
    `query($owner: String!, $name: String!, $number: Int!) {
      repository(owner: $owner, name: $name) {
        pullRequest(number: $number) {
          id headRefOid
          reviews(first: 100, states: [PENDING]) { nodes { id viewerDidAuthor commit { oid } } }
        }
      }
    }`,
    { owner: ref.owner, name: ref.repo, number: ref.number },
  );
  const pr = data.repository?.pullRequest;
  if (!pr) throw new HttpError(404, "Pull request not found");
  return {
    id: pr.id,
    head: pr.headRefOid,
    pending: pr.reviews.nodes.find((review) => review.viewerDidAuthor),
  };
}

async function ensurePendingReviewId(token: string, ref: PullRequestRef, commitSha: string): Promise<string> {
  const { id, head, pending } = await getReviewState(token, ref);
  if (head !== commitSha)
    throw new HttpError(409, "The branch changed. Review the latest commit before continuing.");
  if (pending) {
    if (pending.commit?.oid !== commitSha) {
      throw new HttpError(
        409,
        "Your pending review is on another commit. Check it on GitHub or discard it before continuing.",
      );
    }
    return pending.id;
  }
  const started = await githubGraphql<{
    addPullRequestReview: {
      pullRequestReview: {
        id: string;
        commit: { oid: string } | null;
        pullRequest: { headRefOid: string };
      } | null;
    } | null;
  }>(
    token,
    `mutation($id: ID!, $commit: GitObjectID!) {
      addPullRequestReview(input: { pullRequestId: $id, commitOID: $commit }) {
        pullRequestReview { id commit { oid } pullRequest { headRefOid } }
      }
    }`,
    { id, commit: commitSha },
  );
  const review = started.addPullRequestReview?.pullRequestReview;
  if (!review) throw new HttpError(502, "Could not start a GitHub review");
  if (review.commit?.oid !== commitSha || review.pullRequest.headRefOid !== commitSha) {
    throw new HttpError(409, "The branch changed. Review the latest commit before continuing.");
  }
  return review.id;
}

export async function createInlineComment(userId: string, ref: PullRequestRef, payload: InlineCommentInput) {
  const token = await userToken(userId);
  const side = payload.side === "deletions" ? "LEFT" : "RIGHT";
  if (payload.pending) {
    const reviewId = await ensurePendingReviewId(token, ref, payload.commitSha);
    await githubGraphql(
      token,
      `mutation($input: AddPullRequestReviewThreadInput!) { addPullRequestReviewThread(input: $input) { thread { id } } }`,
      {
        input: {
          pullRequestReviewId: reviewId,
          path: payload.path,
          line: payload.line,
          side,
          body: payload.body,
          ...(payload.startLine !== null && payload.startLine !== payload.line
            ? { startLine: payload.startLine, startSide: side }
            : {}),
        },
      },
    );
    return;
  }
  await github(token, pullPath(ref, "/comments"), {
    method: "POST",
    body: JSON.stringify({
      body: payload.body,
      commit_id: payload.commitSha,
      path: payload.path,
      line: payload.line,
      side,
      ...(payload.startLine !== null && payload.startLine !== payload.line
        ? { start_line: payload.startLine, start_side: side }
        : {}),
    }),
  });
}

export async function replyToInlineComment(
  userId: string,
  ref: PullRequestRef,
  commentId: string,
  body: string,
) {
  const token = await userToken(userId);
  await github(token, pullPath(ref, `/comments/${encodeURIComponent(commentId)}/replies`), {
    method: "POST",
    body: JSON.stringify({ body }),
  });
}

export async function addConversationComment(
  userId: string,
  ref: PullRequestRef,
  body: string,
): Promise<ConversationComment> {
  const token = await userToken(userId);
  const { data } = await github<{
    id: number;
    body: string | null;
    user: { login: string; avatar_url: string } | null;
    created_at: string;
    html_url: string;
  }>(
    token,
    `/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}/issues/${ref.number}/comments`,
    {
      method: "POST",
      body: JSON.stringify({ body }),
    },
  );
  return {
    id: String(data.id),
    author: data.user ? { login: data.user.login, avatarUrl: data.user.avatar_url } : null,
    body: data.body ?? "",
    createdAt: data.created_at,
    githubUrl: data.html_url,
  };
}

export async function resolveReviewThread(
  userId: string,
  ref: PullRequestRef,
  threadId: string,
  resolved: boolean,
) {
  const token = await userToken(userId);
  const ownership = await githubGraphql<{
    node: { pullRequest?: { number: number; repository: { nameWithOwner: string } } } | null;
  }>(
    token,
    `query($id: ID!) { node(id: $id) { ... on PullRequestReviewThread { pullRequest { number repository { nameWithOwner } } } } }`,
    { id: threadId },
  );
  const pr = ownership.node?.pullRequest;
  if (
    !pr ||
    pr.number !== ref.number ||
    pr.repository.nameWithOwner.toLowerCase() !== `${ref.owner}/${ref.repo}`.toLowerCase()
  ) {
    throw new HttpError(404, "Review thread not found");
  }
  const mutation = resolved
    ? `mutation($id: ID!) { resolveReviewThread(input: { threadId: $id }) { thread { id } } }`
    : `mutation($id: ID!) { unresolveReviewThread(input: { threadId: $id }) { thread { id } } }`;
  await githubGraphql(token, mutation, { id: threadId });
}

export async function submitPullRequestReview(
  userId: string,
  ref: PullRequestRef,
  payload: { event: ReviewEvent; body: string | null; commitSha: string },
) {
  const token = await userToken(userId);
  const reviewId = await ensurePendingReviewId(token, ref, payload.commitSha);
  await githubGraphql(
    token,
    `mutation($id: ID!, $event: PullRequestReviewEvent!, $body: String) {
      submitPullRequestReview(input: { pullRequestReviewId: $id, event: $event, body: $body }) {
        pullRequestReview { id }
      }
    }`,
    { id: reviewId, event: payload.event, body: payload.body ?? "" },
  );
}

export async function discardPendingReview(userId: string, ref: PullRequestRef) {
  const token = await userToken(userId);
  const { pending } = await getReviewState(token, ref);
  const pendingId = pending?.id;
  if (!pendingId) return;
  await githubGraphql(
    token,
    `mutation($id: ID!) { deletePullRequestReview(input: { pullRequestReviewId: $id }) { pullRequestReview { id } } }`,
    { id: pendingId },
  );
}

export async function setFilesViewed(userId: string, ref: PullRequestRef, paths: string[], viewed: boolean) {
  const token = await userToken(userId);
  const prId = await getPullRequestNodeId(token, ref);
  const field = viewed ? "markFileAsViewed" : "unmarkFileAsViewed";
  for (let i = 0; i < paths.length; i += 25) {
    const chunk = paths.slice(i, i + 25);
    const aliased = chunk
      .map(
        (path, index) =>
          `m${index}: ${field}(input: { pullRequestId: $id, path: ${JSON.stringify(path)} }) { clientMutationId }`,
      )
      .join("\n");
    await githubGraphql(token, `mutation($id: ID!) {\n${aliased}\n}`, { id: prId });
  }
}

export async function updatePullRequestFields(
  userId: string,
  ref: PullRequestRef,
  patch: { title?: string; body?: string; draft?: boolean },
) {
  const token = await userToken(userId);
  if (patch.title !== undefined || patch.body !== undefined) {
    await github(token, pullPath(ref), {
      method: "PATCH",
      body: JSON.stringify({
        ...(patch.title !== undefined && { title: patch.title }),
        ...(patch.body !== undefined && { body: patch.body }),
      }),
    });
  }
  if (patch.draft !== undefined) {
    const prId = await getPullRequestNodeId(token, ref);
    const mutation = patch.draft
      ? `mutation($id: ID!) { convertPullRequestToDraft(input: { pullRequestId: $id }) { pullRequest { id } } }`
      : `mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { id } } }`;
    await githubGraphql(token, mutation, { id: prId });
  }
}

export async function mergePullRequest(
  userId: string,
  ref: PullRequestRef,
  sha: string,
  method: MergeMethod = "squash",
) {
  const token = await userToken(userId);
  try {
    const { data } = await github<{ merged: boolean; message?: string }>(token, pullPath(ref, "/merge"), {
      method: "PUT",
      body: JSON.stringify({ merge_method: method, sha }),
    });
    if (!data.merged) throw new HttpError(502, data.message ?? "GitHub did not merge this pull request.");
  } catch (error) {
    if (error instanceof HttpError && error.status === 409) {
      throw new HttpError(409, "The branch changed. Review the latest commit before merging.");
    }
    throw error;
  }
}
