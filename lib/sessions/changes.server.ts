import 'server-only';

import { exec, type Container } from './container';
import type { RepoDiff } from './session-types';

/** Prints each git repository under /workspace (at most 3 levels down), relative to it; "." for /workspace itself. */
const FIND_REPOS = `find . -maxdepth 3 -name node_modules -prune -o -type d -name .git -print0 2>/dev/null | sed -z 's#/\\.git$##; s#^\\./##' | head -z -n 20`;

/** Git status of every repository under /workspace: path (relative to /workspace) → "M" | "A" | "D" | "U". */
export async function machineGitStatus(
  machine: Container,
  signal?: AbortSignal,
) {
  const result = await exec(
    machine,
    `
${FIND_REPOS} | while IFS= read -r -d '' repo; do
  printf '%s\\0' "$repo"
  git -C "$repo" status --porcelain=v1 -z -uall 2>/dev/null
  printf '\\0'
done`,
    { signal, timeoutMs: 30_000, outputLimit: 4 * 1024 * 1024 },
  );
  const status: Record<string, string> = Object.create(null);
  if (result.truncated) {
    return status;
  }
  const entries = result.stdout.split('\0');
  let repo = '';
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    if (!repo || !entry) {
      repo = entry;
      continue;
    }
    const code = entry.slice(0, 2);
    const file = entry.slice(3);
    // In porcelain -z, a rename or copy is followed by the old name.
    if (/[RC]/.test(code)) {
      index++;
    }
    const path = repo === '.' ? file : `${repo}/${file}`;
    status[path] =
      code === '??'
        ? 'U'
        : code.includes('D')
          ? 'D'
          : code.includes('A')
            ? 'A'
            : 'M';
  }
  return status;
}

const DIFF_BASE = `def=$(git symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null || true)
base=$(git merge-base HEAD "$def" 2>/dev/null || git rev-parse --verify --quiet HEAD || git hash-object -t tree /dev/null)`;

/** Keep the file index independent of patch sizes. NUL-delimited paths can contain tabs and quotes. */
export async function machineDiff(
  machine: Container,
  signal?: AbortSignal,
): Promise<{ repos: RepoDiff[]; truncated: boolean }> {
  const result = await exec(
    machine,
    `set -e
root=$PWD
${FIND_REPOS} | while IFS= read -r -d '' repo; do
  cd "$root/$repo" || continue
  ${DIFF_BASE}
  printf 'R%s\\0%s\\0%s\\0' "$repo" "$(git branch --show-current)" "\${def:-HEAD}"
  git diff --numstat --no-renames --no-ext-diff -z "$base" | sed -z 's/^/F/'
  git ls-files --others --exclude-standard -z | sed -z 's/^/U/'
done`,
    { signal, outputLimit: 4 * 1024 * 1024, timeoutMs: 60_000 },
  );
  if (result.exitCode) {
    throw new Error('Could not list repository changes.');
  }
  const repos: RepoDiff[] = [];
  const fields = result.stdout.split('\0');
  let current: RepoDiff | undefined;
  // Docker keeps a tail on overflow. Skip the possibly partial record and flag the view as incomplete.
  for (let i = result.truncated ? 1 : 0; i < fields.length; i++) {
    const entry = fields[i];
    if (entry.startsWith('R')) {
      current = {
        repo: entry.slice(1),
        branch: fields[++i] || 'HEAD',
        base: fields[++i],
        files: [],
      };
      repos.push(current);
    } else if (current && entry.startsWith('U')) {
      current.files.push({
        path: entry.slice(1),
        untracked: true,
        added: 0,
        removed: 0,
      });
    } else if (current && entry.startsWith('F')) {
      const [, added, removed, path] =
        /^F(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(entry) ?? [];
      if (path) {
        current.files.push({
          path,
          added: Number(added) || 0,
          removed: Number(removed) || 0,
        });
      }
    }
  }
  return {
    repos: repos.filter(({ files }) => files.length),
    truncated: result.truncated,
  };
}

/** A bounded preview of one literal changed path, fetched only when its row is expanded. */
export async function machineFileDiff(
  machine: Container,
  repo: string,
  path: string,
  signal?: AbortSignal,
) {
  const limit = 256 * 1024;
  const result = await exec(
    machine,
    `set -eo pipefail
cd -- "$REPO"
[ -d .git ]
${DIFF_BASE}
if git --literal-pathspecs ls-files --others --exclude-standard -- "$FILE" | grep -q .; then
  git diff --no-ext-diff --no-color --no-index -- /dev/null "$FILE" | head -c ${limit + 1} || { code=$?; [ "$code" = 1 ] || [ "$code" = 141 ]; }
else
  git --literal-pathspecs diff --no-ext-diff --no-color --no-renames "$base" -- "$FILE" | head -c ${limit + 1} || [ "$?" = 141 ]
fi`,
    {
      signal,
      env: { REPO: repo, FILE: path },
      outputLimit: limit + 1024,
      timeoutMs: 30_000,
    },
  );
  if (result.exitCode) {
    throw new Error('Could not load the file diff.');
  }
  const bytes = Buffer.from(result.stdout);
  const chunk = bytes.subarray(0, limit).toString();
  const lines = chunk.split('\n', 2_001);
  const clipped = lines.slice(0, 2_000).join('\n');
  // A trailing newline after the final line doesn't hide any content.
  return {
    chunk: clipped,
    truncated: bytes.length > limit || chunk.length > clipped.length + 1,
  };
}
