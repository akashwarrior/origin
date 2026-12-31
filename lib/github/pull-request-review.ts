import type { PullState } from '@/lib/github/pull-state';
import type { FileDiffMetadata, Hunk } from '@pierre/diffs';
import { isRepositorySegment } from './repository-name';

export type PullRequestRef = {
  owner: string;
  repo: string;
  number: number;
};

export type GitHubActor = {
  login: string;
  avatarUrl: string;
};

export const REVIEW_REPO_LIMIT = 25;
export const VIEWED_PATH_LIMIT = 500;
export const PR_CHAT_MESSAGE_LIMIT = 60;

export type PullRequestListPage = {
  pulls: PullRequestListItem[];
  total: number;
  nextCursor: string | null;
};

export type PullRequestListItem = {
  owner: string;
  repo: string;
  number: number;
  title: string;
  state: PullState;
  author: Pick<GitHubActor, 'login'> | null;
  headRef: string;
  additions: number;
  deletions: number;
  reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null;
  checkState: 'SUCCESS' | 'FAILURE' | 'PENDING' | 'ERROR' | 'EXPECTED' | null;
  updatedAt: string;
};

export type PullRequestCheck = {
  name: string;
  status: string;
  conclusion: string | null;
  url: string | null;
};

export type PullRequestChecks = {
  title: string;
  state: PullState;
  headSha: string;
  conflict: boolean;
  review: string | null;
  ci: string | null;
  checks: PullRequestCheck[];
  checkCount: number;
};

export type PullRequestCommit = {
  sha: string;
  shortSha: string;
  messageHeadline: string;
  committedDate: string;
  author: GitHubActor | null;
  authorName: string | null;
  url: string;
};

export type ConversationComment = {
  id: string;
  author: GitHubActor | null;
  body: string;
  createdAt: string;
};

export type ConversationVerdict =
  'approved' | 'changes-requested' | 'commented' | 'dismissed';

export type ConversationReview = {
  id: string;
  author: GitHubActor | null;
  verdict: ConversationVerdict;
  body: string;
  submittedAt: string;
};

type ReviewComment = {
  id: string;
  body: string;
  author: GitHubActor | null;
  createdAt: string;
  githubUrl: string;
  pending: boolean;
};

export type InlineCommentInput = {
  body: string;
  commitSha: string;
  path: string;
  line: number;
  side: 'additions' | 'deletions';
  startLine: number | null;
  pending: boolean;
};

export type ReviewThread = {
  id: string | null;
  path: string;
  line: number | null;
  side: 'additions' | 'deletions';
  startLine: number | null;
  isResolved: boolean;
  isOutdated: boolean;
  viewerCanResolve: boolean;
  viewerCanUnresolve: boolean;
  viewerCanReply: boolean;
  comments: ReviewComment[];
};

export type PendingReview = {
  pendingId: string | null;
  commentCount: number;
};

export type ReviewEvent = 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT';
export type MergeMethod = 'squash' | 'merge' | 'rebase';

export type PullRequestSummary = {
  repository: { fullName: string };
  number: number;
  title: string;
  body: string;
  state: PullState;
  author: GitHubActor | null;
  base: { ref: string; sha: string };
  head: { ref: string; sha: string; repoFullName: string | null };
  stats: {
    commits: number;
    changedFiles: number;
    additions: number;
    deletions: number;
    comments: number;
    reviewComments: number;
  };
  assignees: GitHubActor[];
  labels: Array<{ name: string; color: string }>;
  createdAt: string;
  mergedAt: string | null;
  githubUrl: string;
};

export type PullRequestActivity = {
  mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';
  viewerCanUpdate: boolean;
  reviewers: Array<
    GitHubActor & {
      state: 'PENDING' | 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED';
    }
  >;
  checks: PullRequestCheck[];
  comments: ConversationComment[];
  reviews: ConversationReview[];
  commits: PullRequestCommit[];
  hasEarlierDiscussion: boolean;
  threads: ReviewThread[];
  pendingReview: PendingReview;
  viewedFiles: string[];
};

export type PullRequestDetails = PullRequestSummary & PullRequestActivity;

export type PullRequestFile = {
  path: string;
  previousPath: string | null;
  status: 'added' | 'modified' | 'deleted' | 'renamed' | 'copied' | 'unknown';
  additions: number;
  deletions: number;
  changes: number;
  renderability: 'patch' | 'binary-or-large';
  githubUrl: string;
};

export const PR_FILES_PER_PAGE = 100;
export const MAX_GITHUB_FILE_PAGES = 30;

export type PullRequestFilesPayload = {
  files: PullRequestFile[];
  patches: Record<string, string>;
  nextPage: number | null;
  lastPage: number | null;
};

const GENERATED_FILE =
  /(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|Gemfile\.lock|poetry\.lock|composer\.lock|go\.sum)$|\.(?:min\.(?:js|css)|map|snap|generated\.[^/]+)$/i;

/** Files that start collapsed by default so large PRs paint immediately (click to expand). */
export function isLargeOrGeneratedFile(
  file: PullRequestFile,
  patch: string | null,
) {
  if (GENERATED_FILE.test(file.path)) {
    return true;
  }
  if (file.changes > 350) {
    return true;
  }
  if (patch && patch.length > 25_000) {
    return true;
  }
  return false;
}

const PR_URL_PATTERN =
  /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:[/?#].*)?$/i;
const PR_SHORTHAND_PATTERN = /^([^/]+)\/([^/#]+)(?:#|\/pull\/)(\d+)$/i;

export function parsePullRequestRef({
  owner,
  repo,
  number,
}: {
  owner: string;
  repo: string;
  number: string;
}): PullRequestRef | null {
  const id = Number(number);
  if (
    !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(owner) ||
    !isRepositorySegment(repo)
  ) {
    return null;
  }
  return /^\d+$/.test(number) && Number.isSafeInteger(id) && id > 0
    ? { owner, repo, number: id }
    : null;
}

/** Accept a GitHub PR URL or shorthand such as owner/repo#123. */
export function parsePullRequestInput(raw: string): PullRequestRef | null {
  const trimmed = raw.trim();
  const match =
    PR_URL_PATTERN.exec(trimmed) ?? PR_SHORTHAND_PATTERN.exec(trimmed);
  if (!match) {
    return null;
  }
  const [, owner, repo, number] = match;
  return parsePullRequestRef({ owner, repo, number });
}

export function pullApiBase(ref: PullRequestRef) {
  return `/api/github/pulls/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}/${ref.number}`;
}

export function pullRequestPath(ref: PullRequestRef) {
  return `/review/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}/pull/${ref.number}`;
}

/** Wraps a GitHub file patch fragment in a full unified diff header so `@pierre/diffs` parses it cleanly. */
export function toGitPatch(file: PullRequestFile, patch: string) {
  const from =
    file.status === 'added'
      ? '/dev/null'
      : `a/${file.previousPath ?? file.path}`;
  const to = file.status === 'deleted' ? '/dev/null' : `b/${file.path}`;
  const header = [
    `diff --git a/${file.previousPath ?? file.path} b/${file.path}`,
    ...(file.status === 'added' ? ['new file mode 100644'] : []),
    ...(file.status === 'deleted' ? ['deleted file mode 100644'] : []),
    ...(file.status === 'renamed' && file.previousPath
      ? [`rename from ${file.previousPath}`, `rename to ${file.path}`]
      : []),
    `--- ${from}`,
    `+++ ${to}`,
  ].join('\n');
  return `${header}\n${patch}${patch.endsWith('\n') ? '' : '\n'}`;
}

const HUNK_HEADER = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** Extracts the new-side lines `[start..end]` (1-based) from a unified patch fragment, for suggestion blocks. */
export function patchLineText(
  patch: string,
  start: number,
  end: number,
): string[] {
  const rows = patch.split('\n');
  if (rows.at(-1) === '') {
    rows.pop();
  }
  const lines: string[] = [];
  let newLine: number | null = null;
  for (const row of rows) {
    const hunk = HUNK_HEADER.exec(row);
    if (hunk) {
      newLine = Number(hunk[1]);
      continue;
    }
    if (newLine === null || row.startsWith('-') || row.startsWith('\\')) {
      continue;
    }
    if (newLine >= start && newLine <= end) {
      lines.push(row.slice(1));
    }
    newLine += 1;
  }
  return lines;
}

export function canExpandFile(file: PullRequestFile) {
  return (
    file.renderability === 'patch' &&
    file.status !== 'added' &&
    file.status !== 'deleted'
  );
}

function shiftedContent(
  hunk: Hunk,
  additionDelta: number,
  deletionDelta: number,
) {
  return hunk.hunkContent.map(block => ({
    ...block,
    additionLineIndex: block.additionLineIndex + additionDelta,
    deletionLineIndex: block.deletionLineIndex + deletionDelta,
  }));
}

const LINE_SPLIT = /(?<=\n)/;

/** Merges full file contents into a partial `@pierre/diffs` metadata object so unchanged context lines can expand. */
function withFullContents(
  diff: FileDiffMetadata,
  content: string,
): FileDiffMetadata {
  const additionLines = content.length === 0 ? [] : content.split(LINE_SPLIT);
  const deletionLines: string[] = [];
  let nextNewLine = 0;
  for (const hunk of diff.hunks) {
    for (let line = nextNewLine; line < hunk.additionStart - 1; line += 1) {
      deletionLines.push(additionLines[line] ?? '');
    }
    deletionLines.push(
      ...diff.deletionLines.slice(
        hunk.deletionLineIndex,
        hunk.deletionLineIndex + hunk.deletionCount,
      ),
    );
    nextNewLine = hunk.additionStart - 1 + hunk.additionCount;
  }
  for (let line = nextNewLine; line < additionLines.length; line += 1) {
    deletionLines.push(additionLines[line] ?? '');
  }
  const hunks = diff.hunks.map(hunk => ({
    ...hunk,
    additionLineIndex: hunk.additionStart - 1,
    deletionLineIndex: hunk.deletionStart - 1,
    hunkContent: shiftedContent(
      hunk,
      hunk.additionStart - 1 - hunk.additionLineIndex,
      hunk.deletionStart - 1 - hunk.deletionLineIndex,
    ),
  }));
  return {
    ...diff,
    hunks,
    additionLines,
    deletionLines,
    isPartial: false,
    cacheKey: diff.cacheKey ? `full:${diff.cacheKey}` : undefined,
  };
}

const enrichedCache = new WeakMap<
  FileDiffMetadata,
  { content: string; enriched: FileDiffMetadata }
>();

export function enrichWithContents(
  diff: FileDiffMetadata,
  content: string,
): FileDiffMetadata {
  const cached = enrichedCache.get(diff);
  if (cached?.content === content) {
    return cached.enriched;
  }
  const enriched = withFullContents(diff, content);
  enrichedCache.set(diff, { content, enriched });
  return enriched;
}

/** Splits a comment body into alternating markdown text and GitHub `suggestion` fenced blocks. */
export function parseCommentSegments(
  body: string,
): Array<
  { type: 'markdown'; text: string } | { type: 'suggestion'; lines: string[] }
> {
  const segments: Array<
    { type: 'markdown'; text: string } | { type: 'suggestion'; lines: string[] }
  > = [];
  const regex = /```suggestion\r?\n([\s\S]*?)```/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(body)) !== null) {
    const before = body.slice(lastIndex, match.index).trim();
    if (before) {
      segments.push({ type: 'markdown', text: before });
    }
    const raw = match[1].replace(/\r?\n$/, '');
    segments.push({
      type: 'suggestion',
      lines: raw === '' ? [] : raw.split(/\r?\n/),
    });
    lastIndex = match.index + match[0].length;
  }
  const after = body.slice(lastIndex).trim();
  if (after) {
    segments.push({ type: 'markdown', text: after });
  }
  return segments;
}

type FileTreeDirectory = {
  type: 'directory';
  key: string;
  label: string;
  depth: number;
  fileCount: number;
  children: FileTreeNode[];
};

type FileTreeLeaf = {
  type: 'file';
  depth: number;
  name: string;
  file: PullRequestFile;
};

export type FileTreeNode = FileTreeDirectory | FileTreeLeaf;

type TrieDir = {
  name: string;
  dirs: Map<string, TrieDir>;
  files: PullRequestFile[];
};

function compressTrieDir(dir: TrieDir) {
  let label = dir.name;
  let current = dir;
  while (current.files.length === 0 && current.dirs.size === 1) {
    const only = current.dirs.values().next().value;
    if (!only) {
      break;
    }
    label = `${label}/${only.name}`;
    current = only;
  }
  return { label, current };
}

function buildNodes(
  parent: TrieDir,
  prefix: string,
  depth: number,
): { nodes: FileTreeNode[]; count: number } {
  const nodes: FileTreeNode[] = [];
  let total = 0;

  const sortedDirs = [...parent.dirs.values()].sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const dir of sortedDirs) {
    const { label, current } = compressTrieDir(dir);
    const key = prefix ? `${prefix}/${label}` : label;
    const child = buildNodes(current, key, depth + 1);
    total += child.count;
    nodes.push({
      type: 'directory',
      key,
      label,
      depth,
      fileCount: child.count,
      children: child.nodes,
    });
  }

  const sortedFiles = [...parent.files].sort((a, b) =>
    a.path.localeCompare(b.path),
  );
  for (const file of sortedFiles) {
    total += 1;
    nodes.push({
      type: 'file',
      depth,
      name: file.path.slice(file.path.lastIndexOf('/') + 1),
      file,
    });
  }

  return { nodes, count: total };
}

/** Builds a sorted, single-child-compacted folder tree from flat PR file paths. */
export function buildFileTree(
  files: readonly PullRequestFile[],
): FileTreeNode[] {
  const root: TrieDir = { name: '', dirs: new Map(), files: [] };
  for (const file of files) {
    const parts = file.path.split('/');
    let node = root;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const segment = parts[i];
      let next = node.dirs.get(segment);
      if (!next) {
        next = { name: segment, dirs: new Map(), files: [] };
        node.dirs.set(segment, next);
      }
      node = next;
    }
    node.files.push(file);
  }
  return buildNodes(root, '', 0).nodes;
}

type FlatFileTreeRow =
  | {
      type: 'directory';
      key: string;
      label: string;
      depth: number;
      fileCount: number;
      open: boolean;
    }
  | {
      type: 'file';
      key: string;
      depth: number;
      name: string;
      file: PullRequestFile;
    };

/** Flattens visible (non-collapsed) tree nodes into a single array for O(1)-DOM virtualization. */
export function flattenVisibleFileTree(
  nodes: readonly FileTreeNode[],
  collapsedDirs: ReadonlySet<string>,
  forceExpand: boolean,
): FlatFileTreeRow[] {
  const rows: FlatFileTreeRow[] = [];
  const walk = (list: readonly FileTreeNode[]) => {
    for (const node of list) {
      if (node.type === 'directory') {
        const open = forceExpand || !collapsedDirs.has(node.key);
        rows.push({
          type: 'directory',
          key: `dir:${node.key}`,
          label: node.label,
          depth: node.depth,
          fileCount: node.fileCount,
          open,
        });
        if (open) {
          walk(node.children);
        }
      } else {
        rows.push({
          type: 'file',
          key: node.file.path,
          depth: node.depth,
          name: node.name,
          file: node.file,
        });
      }
    }
  };
  walk(nodes);
  return rows;
}
