import 'server-only';

import { HttpError } from '@/lib/http.server';

import { userToken } from './app.server';
import { checkNodes, parseCheck, type CheckContext } from './checks';
import { github, githubGraphql } from './client.server';
import {
  MAX_GITHUB_FILE_PAGES,
  PR_FILES_PER_PAGE,
  type ConversationComment,
  type ConversationReview,
  type ConversationVerdict,
  type GitHubActor,
  type InlineCommentInput,
  type MergeMethod,
  type PendingReview,
  type PullRequestActivity,
  type PullRequestCommit,
  type PullRequestFile,
  type PullRequestFilesPayload,
  type PullRequestListItem,
  type PullRequestListPage,
  type PullRequestRef,
  type PullRequestSummary,
  type ReviewEvent,
  type ReviewThread,
} from './pull-request-review';
import { graphPullState, restPullState } from './pull-state';

function pullPath(ref: PullRequestRef, suffix = '') {
  return `/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}/pulls/${ref.number}${suffix}`;
}

async function queryPull<T>(
  token: string,
  ref: PullRequestRef,
  fields: string,
  signal?: AbortSignal,
) {
  const { repository } = await githubGraphql<{
    repository: { pullRequest: T | null } | null;
  }>(
    token,
    `query($owner: String!, $repo: String!, $number: Int!) {
      repository(owner: $owner, name: $repo) {
        pullRequest(number: $number) { ${fields} }
      }
    }`,
    { owner: ref.owner, repo: ref.repo, number: ref.number },
    signal,
  );
  if (!repository?.pullRequest) {
    throw new HttpError(404, 'Pull request not found');
  }
  return repository.pullRequest;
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

interface RawSearchNode extends Omit<
  PullRequestListItem,
  'owner' | 'repo' | 'state' | 'headRef' | 'checkState'
> {
  __typename: 'PullRequest';
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  isDraft: boolean;
  headRefName: string;
  repository: { name: string; owner: { login: string } };
  commits: {
    nodes: Array<{
      commit: {
        statusCheckRollup: { state: PullRequestListItem['checkState'] } | null;
      };
    }>;
  };
}

export async function listPullRequests(
  userId: string,
  repos: string[],
  state: 'open' | 'closed',
  cursor: string | undefined,
  signal: AbortSignal,
): Promise<PullRequestListPage> {
  const terms = ['is:pr', `is:${state}`, ...repos.map(repo => `repo:${repo}`)];
  const { search } = await githubGraphql<{
    search: {
      nodes: Array<RawSearchNode | { __typename: string } | null>;
      issueCount: number;
      pageInfo: PageInfo;
    };
  }>(
    await userToken(userId),
    SEARCH_PULLS_QUERY,
    { q: terms.join(' '), after: cursor },
    signal,
  );

  const pulls = search.nodes
    .filter((node): node is RawSearchNode => node?.__typename === 'PullRequest')
    .map(node => ({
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
      checkState:
        node.commits.nodes[0]?.commit.statusCheckRollup?.state ?? null,
      updatedAt: node.updatedAt,
    }));
  const { issueCount, pageInfo } = search;
  return {
    pulls,
    total: issueCount,
    nextCursor: pageInfo.hasNextPage ? pageInfo.endCursor : null,
  };
}

interface RawRestPull {
  number: number;
  title: string;
  body: string | null;
  state: string;
  draft?: boolean;
  html_url: string;
  created_at: string;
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
    repo: { full_name: string };
  };
  head: {
    ref: string;
    sha: string;
    repo: { full_name: string } | null;
  };
}

export async function getPullRequestSummary(
  userId: string,
  ref: PullRequestRef,
  signal?: AbortSignal,
) {
  return fetchSummary(await userToken(userId), ref, signal);
}

async function fetchSummary(
  token: string,
  ref: PullRequestRef,
  signal?: AbortSignal,
): Promise<PullRequestSummary> {
  const { data: pr } = await github<RawRestPull>(token, pullPath(ref), {
    signal,
  });
  return {
    repository: { fullName: pr.base.repo.full_name },
    number: pr.number,
    title: pr.title,
    body: pr.body ?? '',
    state: restPullState(pr),
    author: pr.user
      ? { login: pr.user.login, avatarUrl: pr.user.avatar_url }
      : null,
    base: { ref: pr.base.ref, sha: pr.base.sha },
    head: {
      ref: pr.head.ref,
      sha: pr.head.sha,
      repoFullName: pr.head.repo?.full_name ?? null,
    },
    stats: {
      commits: pr.commits,
      changedFiles: pr.changed_files,
      additions: pr.additions,
      deletions: pr.deletions,
      comments: pr.comments,
      reviewComments: pr.review_comments,
    },
    assignees: (pr.assignees ?? []).map(a => ({
      login: a.login,
      avatarUrl: a.avatar_url,
    })),
    labels: (pr.labels ?? [])
      .filter((l): l is { name: string; color?: string } => Boolean(l.name))
      .map(l => ({ name: l.name, color: l.color ?? '6e7681' })),
    createdAt: pr.created_at,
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
const VIEWED_FIELDS =
  'pageInfo { hasNextPage endCursor } nodes { path viewerViewedState }';

const CHECK_FIELDS = `pageInfo { hasNextPage endCursor }
  ${checkNodes}`;

const ACTIVITY_FIELDS = `
  id
  mergeable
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
      author { login avatarUrl }
      comments(first: 1) { totalCount }
    }
  }
  reviewThreads(first: 50) { ${THREAD_FIELDS} }
  files(first: 100) { ${VIEWED_FIELDS} }
`;

interface PageInfo {
  hasNextPage: boolean;
  endCursor: string | null;
}

async function collectPages<T>(
  token: string,
  id: string,
  field: 'reviewThreads' | 'files' | 'comments' | 'contexts',
  first: Page<T>,
  signal?: AbortSignal,
) {
  const [type, fields] = {
    reviewThreads: ['PullRequest', THREAD_FIELDS],
    files: ['PullRequest', VIEWED_FIELDS],
    comments: ['PullRequestReviewThread', COMMENT_FIELDS],
    contexts: ['StatusCheckRollup', CHECK_FIELDS],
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
    if (!after) {
      throw new HttpError(502, 'GitHub did not provide a page cursor.');
    }
    const { node } = await githubGraphql<{
      node: { page: typeof first } | null;
    }>(token, query, { id, after }, signal);
    if (!node?.page || node.page.pageInfo.endCursor === after) {
      throw new HttpError(
        502,
        'GitHub could not load the next page of review activity.',
      );
    }
    first.nodes.push(...node.page.nodes);
    info = node.page.pageInfo;
  }
}

interface Page<T> {
  pageInfo: PageInfo;
  nodes: T[];
}
interface Discussion<T> {
  pageInfo: { hasPreviousPage: boolean };
  nodes: T[];
}
type RawComment = ConversationComment & {
  fullDatabaseId: string | number | null;
};
type RawReview = Omit<RawComment, 'createdAt'> & {
  state: string;
  submittedAt: string | null;
  comments: { totalCount: number };
};
type RawThread = Omit<ReviewThread, 'side' | 'comments'> & {
  diffSide: 'LEFT' | 'RIGHT';
  comments: Page<Omit<RawComment, 'id'> & { state: string; url: string }>;
};
interface RawActivity {
  id: string;
  mergeable: PullRequestActivity['mergeable'];
  viewerCanUpdate: boolean;
  reviewRequests: { nodes: Array<{ requestedReviewer: GitHubActor | null }> };
  latestReviews: {
    nodes: Array<{ state: string; author: GitHubActor | null }>;
  };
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
        statusCheckRollup: { id: string; contexts: Page<CheckContext> } | null;
      };
    }>;
  };
  pending: {
    nodes: Array<{
      id: string;
      viewerDidAuthor: boolean;
      comments: { totalCount: number };
    }>;
  };
  comments: Discussion<RawComment>;
  reviews: Discussion<RawReview>;
  reviewThreads: Page<RawThread>;
  files: Page<{ path: string; viewerViewedState: string }>;
}

const VERDICTS: Record<string, ConversationVerdict> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes-requested',
  COMMENTED: 'commented',
  DISMISSED: 'dismissed',
};

export async function getPullRequestActivity(
  userId: string,
  ref: PullRequestRef,
  signal?: AbortSignal,
): Promise<PullRequestActivity> {
  const token = await userToken(userId);
  const pr = await queryPull<RawActivity>(token, ref, ACTIVITY_FIELDS, signal);
  const rollup = pr.head.nodes[0]?.commit.statusCheckRollup;
  await Promise.all([
    rollup &&
      collectPages(token, rollup.id, 'contexts', rollup.contexts, signal),
    collectPages(token, pr.id, 'reviewThreads', pr.reviewThreads, signal),
    collectPages(token, pr.id, 'files', pr.files, signal),
  ]);
  for (const { id, comments } of pr.reviewThreads.nodes) {
    if (comments.pageInfo.hasNextPage) {
      await collectPages(token, id, 'comments', comments, signal);
    }
  }

  const reviewersMap = new Map<
    string,
    PullRequestActivity['reviewers'][number]
  >();
  for (const rev of pr.latestReviews.nodes) {
    if (!rev.author) {
      continue;
    }
    const state =
      rev.state === 'APPROVED' || rev.state === 'CHANGES_REQUESTED'
        ? rev.state
        : 'COMMENTED';
    reviewersMap.set(rev.author.login, { ...rev.author, state });
  }
  for (const req of pr.reviewRequests.nodes) {
    const actor = req.requestedReviewer;
    if (actor?.login && !reviewersMap.has(actor.login)) {
      reviewersMap.set(actor.login, { ...actor, state: 'PENDING' });
    }
  }

  const checks = rollup?.contexts.nodes.map(parseCheck) ?? [];

  const commits: PullRequestCommit[] = pr.commits.nodes.map(node => ({
    sha: node.commit.oid,
    shortSha: node.commit.abbreviatedOid,
    messageHeadline: node.commit.messageHeadline,
    committedDate: node.commit.committedDate,
    author: node.commit.author?.user ?? null,
    authorName: node.commit.author?.name ?? null,
    url: node.url,
  }));

  const comments = pr.comments.nodes.map(({ fullDatabaseId, ...comment }) => ({
    ...comment,
    id: String(fullDatabaseId ?? comment.id),
  }));

  const pending = pr.pending.nodes.find(review => review.viewerDidAuthor);
  const pendingReview: PendingReview = {
    pendingId: pending?.id ?? null,
    commentCount: pending?.comments.totalCount ?? 0,
  };
  const reviews: ConversationReview[] = [];
  for (const r of pr.reviews.nodes) {
    const verdict = VERDICTS[r.state];
    if (!verdict || !r.submittedAt) {
      continue;
    }
    if (
      verdict === 'commented' &&
      !r.body.trim() &&
      r.comments.totalCount === 0
    ) {
      continue;
    }
    reviews.push({
      id: String(r.fullDatabaseId ?? r.id),
      author: r.author,
      verdict,
      body: r.body,
      submittedAt: r.submittedAt,
    });
  }

  const threads: ReviewThread[] = pr.reviewThreads.nodes.map(
    ({ diffSide, comments, ...thread }) => ({
      ...thread,
      side: diffSide === 'LEFT' ? 'deletions' : 'additions',
      comments: comments.nodes.map(
        ({ fullDatabaseId, state, url, ...comment }) => ({
          ...comment,
          id: String(fullDatabaseId ?? ''),
          githubUrl: url,
          pending: state === 'PENDING',
        }),
      ),
    }),
  );

  return {
    hasEarlierDiscussion:
      pr.comments.pageInfo.hasPreviousPage ||
      pr.reviews.pageInfo.hasPreviousPage,
    mergeable: pr.mergeable,
    viewerCanUpdate: pr.viewerCanUpdate,
    reviewers: [...reviewersMap.values()],
    checks,
    comments,
    reviews,
    commits,
    threads,
    pendingReview,
    viewedFiles: pr.files.nodes
      .filter(f => f.viewerViewedState === 'VIEWED')
      .map(f => f.path),
  };
}

interface RawFile {
  filename: string;
  previous_filename?: string;
  status: string;
  additions: number;
  deletions: number;
  changes: number;
  patch?: string;
  blob_url?: string | null;
}

function normalizeFileStatus(status: string): PullRequestFile['status'] {
  if (status === 'removed') {
    return 'deleted';
  }
  if (
    status === 'added' ||
    status === 'modified' ||
    status === 'renamed' ||
    status === 'copied'
  ) {
    return status;
  }
  return 'unknown';
}

const MAX_INLINE_PATCH_CHARS = 80_000;

interface Revision {
  baseRefOid: string;
  headRefOid: string;
}

function verifyRevision(pull: Revision, base: string, head: string) {
  if (pull.baseRefOid !== base || pull.headRefOid !== head) {
    throw new HttpError(409, 'The pull request changed while loading files.');
  }
}

async function fetchFilePage(
  token: string,
  ref: PullRequestRef,
  page: number,
  signal?: AbortSignal,
) {
  const { data } = await github<RawFile[]>(
    token,
    pullPath(ref, `/files?per_page=${PR_FILES_PER_PAGE}&page=${page}`),
    { signal },
  );
  return data;
}

export async function getPullRequestFiles(
  userId: string,
  ref: PullRequestRef,
  { base, head, page = 1 }: { base: string; head: string; page?: number },
  signal?: AbortSignal,
): Promise<PullRequestFilesPayload> {
  const token = await userToken(userId);
  const data = await fetchFilePage(token, ref, page, signal);
  // GitHub file pages can change while loading. Check both refs before caching a page.
  const pull = await queryPull<Revision>(
    token,
    ref,
    'baseRefOid headRefOid',
    signal,
  );
  verifyRevision(pull, base, head);

  const files: PullRequestFile[] = [];
  const patches: Record<string, string> = Object.create(null);
  for (const file of data) {
    const inlinePatch =
      file.patch && file.patch.length <= MAX_INLINE_PATCH_CHARS
        ? file.patch
        : undefined;
    if (inlinePatch) {
      patches[file.filename] = inlinePatch;
    }
    files.push({
      path: file.filename,
      previousPath: file.previous_filename ?? null,
      status: normalizeFileStatus(file.status),
      additions: file.additions,
      deletions: file.deletions,
      changes: file.changes,
      renderability: inlinePatch ? 'patch' : 'binary-or-large',
      githubUrl:
        file.blob_url ??
        `https://github.com/${ref.owner}/${ref.repo}/pull/${ref.number}/files`,
    });
  }
  return { files, patches };
}

const CHAT_DIFF_LIMIT = 60_000;
const CHAT_PAGE_BATCH = 5;

type ChatThread = Pick<ReviewThread, 'path' | 'line' | 'isResolved'> & {
  comments: {
    nodes: Array<{ author: { login: string } | null; body: string }>;
  };
};

export async function getPullRequestChatContext(
  userId: string,
  ref: PullRequestRef,
  signal: AbortSignal,
) {
  const token = await userToken(userId);
  const summary = await fetchSummary(token, ref, signal);
  const pages = Math.min(
    MAX_GITHUB_FILE_PAGES,
    Math.ceil(summary.stats.changedFiles / PR_FILES_PER_PAGE),
  );
  const files: Array<
    Pick<PullRequestFile, 'path' | 'status' | 'additions' | 'deletions'>
  > = [];
  const patches: Array<{ path: string; patch: string }> = [];
  let remaining = CHAT_DIFF_LIMIT;
  let truncated = false;
  for (let page = 1; page <= pages; page += CHAT_PAGE_BATCH) {
    const batch = await Promise.all(
      Array.from(
        { length: Math.min(CHAT_PAGE_BATCH, pages - page + 1) },
        (_, i) => fetchFilePage(token, ref, page + i, signal),
      ),
    );
    for (const file of batch.flat()) {
      const { filename: path, patch, status, additions, deletions } = file;
      files.push({
        path,
        status: normalizeFileStatus(status),
        additions,
        deletions,
      });
      if (!patch) {
        continue;
      }
      if (patch.length > remaining) {
        truncated = true;
        continue;
      }
      patches.push({ path, patch });
      remaining -= patch.length;
    }
  }
  const pull = await queryPull<
    Revision & { reviewThreads: { nodes: ChatThread[] } }
  >(
    token,
    ref,
    `baseRefOid headRefOid
      reviewThreads(first: 25) {
        nodes { path line isResolved comments(first: 1) { nodes { author { login } body } } }
      }`,
    signal,
  );
  verifyRevision(pull, summary.base.sha, summary.head.sha);
  return {
    summary,
    files,
    patches,
    truncated,
    threads: pull.reviewThreads.nodes,
  };
}

export async function getPullRequestFileContent(
  userId: string,
  ref: PullRequestRef,
  filePath: string,
  sha: string,
  signal?: AbortSignal,
): Promise<string | null> {
  const segments = filePath.split('/');
  if (
    segments.some(segment => !segment || segment === '.' || segment === '..')
  ) {
    throw new HttpError(400, 'Invalid repository file path');
  }
  const path = segments.map(encodeURIComponent).join('/');
  const token = await userToken(userId);
  try {
    const { data } = await github<
      { content?: string; encoding?: string } | unknown[]
    >(
      token,
      `/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}/contents/${path}?ref=${encodeURIComponent(sha)}`,
      { signal },
    );
    if (
      Array.isArray(data) ||
      data.encoding !== 'base64' ||
      typeof data.content !== 'string'
    ) {
      return null;
    }
    return Buffer.from(data.content, 'base64').toString('utf8');
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) {
      return null;
    }
    throw error;
  }
}

async function getReviewState(token: string, ref: PullRequestRef) {
  const pr = await queryPull<{
    id: string;
    headRefOid: string;
    reviews: {
      nodes: Array<{
        id: string;
        viewerDidAuthor: boolean;
        commit: { oid: string } | null;
      }>;
    };
  }>(
    token,
    ref,
    `id headRefOid
    reviews(first: 100, states: [PENDING]) { nodes { id viewerDidAuthor commit { oid } } }`,
  );
  return {
    id: pr.id,
    head: pr.headRefOid,
    pending: pr.reviews.nodes.find(review => review.viewerDidAuthor),
  };
}

async function ensurePendingReviewId(
  token: string,
  ref: PullRequestRef,
  commitSha: string,
): Promise<string> {
  const { id, head, pending } = await getReviewState(token, ref);
  if (head !== commitSha) {
    throw new HttpError(
      409,
      'The branch changed. Review the latest commit before continuing.',
    );
  }
  if (pending) {
    if (pending.commit?.oid !== commitSha) {
      throw new HttpError(
        409,
        'Your pending review is on another commit. Check it on GitHub or discard it before continuing.',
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
  if (!review) {
    throw new HttpError(502, 'Could not start a GitHub review');
  }
  if (
    review.commit?.oid !== commitSha ||
    review.pullRequest.headRefOid !== commitSha
  ) {
    throw new HttpError(
      409,
      'The branch changed. Review the latest commit before continuing.',
    );
  }
  return review.id;
}

export async function createInlineComment(
  userId: string,
  ref: PullRequestRef,
  payload: InlineCommentInput,
) {
  const token = await userToken(userId);
  const side = payload.side === 'deletions' ? 'LEFT' : 'RIGHT';
  const { path, line, body, startLine } = payload;
  const comment = { path, line, body, side };
  const multiline = startLine !== null && startLine !== line;
  if (payload.pending) {
    const reviewId = await ensurePendingReviewId(token, ref, payload.commitSha);
    await githubGraphql(
      token,
      `mutation($input: AddPullRequestReviewThreadInput!) { addPullRequestReviewThread(input: $input) { thread { id } } }`,
      {
        input: {
          pullRequestReviewId: reviewId,
          ...comment,
          ...(multiline ? { startLine, startSide: side } : {}),
        },
      },
    );
    return;
  }
  await github(token, pullPath(ref, '/comments'), {
    method: 'POST',
    body: {
      ...comment,
      commit_id: payload.commitSha,
      ...(multiline ? { start_line: startLine, start_side: side } : {}),
    },
  });
}

export async function replyToInlineComment(
  userId: string,
  ref: PullRequestRef,
  commentId: string,
  body: string,
) {
  const token = await userToken(userId);
  await github(
    token,
    pullPath(ref, `/comments/${encodeURIComponent(commentId)}/replies`),
    {
      method: 'POST',
      body: { body },
    },
  );
}

export async function addConversationComment(
  userId: string,
  ref: PullRequestRef,
  body: string,
) {
  const token = await userToken(userId);
  await github(
    token,
    `/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}/issues/${ref.number}/comments`,
    {
      method: 'POST',
      body: { body },
    },
  );
}

export async function resolveReviewThread(
  userId: string,
  ref: PullRequestRef,
  threadId: string,
  resolved: boolean,
) {
  const token = await userToken(userId);
  const ownership = await githubGraphql<{
    node: {
      pullRequest?: { number: number; repository: { nameWithOwner: string } };
    } | null;
  }>(
    token,
    `query($id: ID!) { node(id: $id) { ... on PullRequestReviewThread { pullRequest { number repository { nameWithOwner } } } } }`,
    { id: threadId },
  );
  const pr = ownership.node?.pullRequest;
  if (
    !pr ||
    pr.number !== ref.number ||
    pr.repository.nameWithOwner.toLowerCase() !==
      `${ref.owner}/${ref.repo}`.toLowerCase()
  ) {
    throw new HttpError(404, 'Review thread not found');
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
    { id: reviewId, event: payload.event, body: payload.body ?? '' },
  );
}

export async function discardPendingReview(
  userId: string,
  ref: PullRequestRef,
) {
  const token = await userToken(userId);
  const { pending } = await getReviewState(token, ref);
  const pendingId = pending?.id;
  if (!pendingId) {
    return;
  }
  await githubGraphql(
    token,
    `mutation($id: ID!) { deletePullRequestReview(input: { pullRequestReviewId: $id }) { pullRequestReview { id } } }`,
    { id: pendingId },
  );
}

export async function setFilesViewed(
  userId: string,
  ref: PullRequestRef,
  paths: string[],
  viewed: boolean,
) {
  const token = await userToken(userId);
  const { id } = await queryPull<{ id: string }>(token, ref, 'id');
  const field = viewed ? 'markFileAsViewed' : 'unmarkFileAsViewed';
  for (let i = 0; i < paths.length; i += 25) {
    const chunk = paths.slice(i, i + 25);
    const aliased = chunk
      .map(
        (path, index) =>
          `m${index}: ${field}(input: { pullRequestId: $id, path: ${JSON.stringify(path)} }) { clientMutationId }`,
      )
      .join('\n');
    await githubGraphql(token, `mutation($id: ID!) {\n${aliased}\n}`, { id });
  }
}

export async function updatePullRequestFields(
  userId: string,
  ref: PullRequestRef,
  patch: { title?: string; body?: string; draft?: boolean },
) {
  const token = await userToken(userId);
  const { title, body, draft } = patch;
  if (title !== undefined || body !== undefined) {
    await github(token, pullPath(ref), {
      method: 'PATCH',
      body: { title, body },
    });
  }
  if (draft !== undefined) {
    const { id } = await queryPull<{ id: string }>(token, ref, 'id');
    const mutation = draft
      ? `mutation($id: ID!) { convertPullRequestToDraft(input: { pullRequestId: $id }) { pullRequest { id } } }`
      : `mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { id } } }`;
    await githubGraphql(token, mutation, { id });
  }
}

export async function mergePullRequest(
  userId: string,
  ref: PullRequestRef,
  sha: string,
  method: MergeMethod = 'squash',
) {
  const token = await userToken(userId);
  try {
    const { data } = await github<{ merged: boolean; message?: string }>(
      token,
      pullPath(ref, '/merge'),
      {
        method: 'PUT',
        body: { merge_method: method, sha },
      },
    );
    if (!data.merged) {
      throw new HttpError(
        502,
        data.message ?? 'GitHub did not merge this pull request.',
      );
    }
  } catch (error) {
    if (error instanceof HttpError && error.status === 409) {
      throw new HttpError(
        409,
        'The branch changed. Review the latest commit before merging.',
      );
    }
    throw error;
  }
}
