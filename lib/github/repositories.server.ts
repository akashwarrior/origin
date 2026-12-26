import "server-only";

import { BRAND } from "@/lib/brand";
import type { GitHubRepository } from "@/lib/sessions/session-types";

import { repoInstallationToken, userToken } from "./app.server";
import { github } from "./client.server";
import { restPullState } from "./pull-state";

function nextPage(headers: Headers, page: number) {
  return headers.get("link")?.includes('rel="next"') ? page + 1 : null;
}

type RawRepo = {
  full_name: string;
  default_branch: string;
  private: boolean;
  html_url: string;
  description: string | null;
  pushed_at: string | null;
  permissions?: { push?: boolean };
};

/**
 * The repositories the person can use: theirs (owned, collaborator, organization) that the app is
 * installed on, most recently pushed first. A user token only reaches those.
 */
export async function listRepositories(userId: string, page = 1) {
  const { data, headers } = await github<RawRepo[]>(
    await userToken(userId),
    `/user/repos?per_page=100&page=${page}&sort=pushed&affiliation=owner,collaborator,organization_member`,
  );
  const repositories: GitHubRepository[] = data.map((repo) => ({
    fullName: repo.full_name,
    defaultBranch: repo.default_branch,
    private: repo.private,
    htmlUrl: repo.html_url,
    description: repo.description,
    pushedAt: repo.pushed_at,
  }));
  return { repositories, nextPage: nextPage(headers, page) };
}

/** Include the default branch on page one even if GitHub lists it on a later page. */
export async function listBranches(userId: string, fullName: string, page: number) {
  const token = await userToken(userId);
  const [repo, { data, headers }] = await Promise.all([
    page === 1 ? github<RawRepo>(token, `/repos/${fullName}`) : undefined,
    github<Array<{ name: string }>>(token, `/repos/${fullName}/branches?per_page=100&page=${page}`),
  ]);
  const names = data.map((branch) => branch.name);
  const branches = repo
    ? [repo.data.default_branch, ...names.filter((name) => name !== repo.data.default_branch)]
    : names;
  return { branches, nextPage: nextPage(headers, page) };
}

/** Throws unless the person can push to `fullName` through the app (so the app may open a pull request there for them). */
export async function requirePushAccess(userId: string, fullName: string) {
  const token = await userToken(userId);
  const { data } = await github<RawRepo>(token, `/repos/${fullName}`);
  if (data.full_name.toLowerCase() !== fullName.toLowerCase() || !data.permissions?.push)
    throw new Error(`The user can't push to ${fullName}, so ${BRAND.name} won't open a pull request there.`);
  return { token, defaultBranch: data.default_branch };
}

/** Pull requests the agent opens and updates: as the app (`origin[bot]`), with the repository's installation token. */

type PublishedPull = {
  number: number;
  html_url: string;
  state: string;
  merged_at: string | null;
  draft: boolean;
  head: { sha: string };
};

function publishedPull(data: PublishedPull) {
  return { number: data.number, url: data.html_url, state: restPullState(data), headSha: data.head.sha };
}

export async function createPullRequest(
  fullName: string,
  input: { title: string; body: string; head: string; base: string; draft?: boolean },
) {
  const { data } = await github<PublishedPull>(
    await repoInstallationToken(fullName),
    `/repos/${fullName}/pulls`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
  return publishedPull(data);
}

export async function updatePullRequest(
  fullName: string,
  number: number,
  input: { title?: string; body?: string },
) {
  const { data } = await github<PublishedPull>(
    await repoInstallationToken(fullName),
    `/repos/${fullName}/pulls/${number}`,
    {
      method: "PATCH",
      body: JSON.stringify(input),
    },
  );
  return publishedPull(data);
}
