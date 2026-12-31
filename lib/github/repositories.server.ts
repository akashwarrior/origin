import 'server-only';

import { linkedSession } from '@/lib/sessions/pr-body';
import { BRAND } from '@/lib/brand';
import type { GitHubRepository } from '@/lib/sessions/session-types';

import { appSlug, repoInstallationToken, userToken } from './app.server';
import { github } from './client.server';
import { restPullState } from './pull-state';

function nextPage(headers: Headers, page: number) {
  return headers.get('link')?.includes('rel="next"') ? page + 1 : null;
}

type RawRepo = {
  full_name: string;
  default_branch: string;
  private: boolean;
  description: string | null;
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
  const repositories: GitHubRepository[] = data.map(repo => ({
    fullName: repo.full_name,
    defaultBranch: repo.default_branch,
    private: repo.private,
    description: repo.description,
  }));
  return { repositories, nextPage: nextPage(headers, page) };
}

/** Include the default branch on page one even if GitHub lists it on a later page. */
export async function listBranches(
  userId: string,
  fullName: string,
  page: number,
) {
  const token = await userToken(userId);
  const [repo, { data, headers }] = await Promise.all([
    page === 1 ? github<RawRepo>(token, `/repos/${fullName}`) : undefined,
    github<Array<{ name: string }>>(
      token,
      `/repos/${fullName}/branches?per_page=100&page=${page}`,
    ),
  ]);
  const names = data.map(branch => branch.name);
  const branches = repo
    ? [
        repo.data.default_branch,
        ...names.filter(name => name !== repo.data.default_branch),
      ]
    : names;
  return { branches, nextPage: nextPage(headers, page) };
}

/** Throws unless the person can push to `fullName` through the app (so the app may open a pull request there for them). */
export async function requirePushAccess(userId: string, fullName: string) {
  const token = await userToken(userId);
  const { data } = await github<RawRepo>(token, `/repos/${fullName}`);
  if (
    data.full_name.toLowerCase() !== fullName.toLowerCase() ||
    !data.permissions?.push
  ) {
    throw new Error(
      `The user can't push to ${fullName}, so ${BRAND.name} won't open a pull request there.`,
    );
  }
  return { token, defaultBranch: data.default_branch };
}

/** Never take over a PR from another session that happens to use the same branch. */
export async function existingSessionPull(
  token: string,
  fullName: string,
  branch: string,
  projectId: string,
) {
  const [owner] = fullName.split('/');
  const params = new URLSearchParams({
    state: 'open',
    head: `${owner}:${branch}`,
    per_page: '100',
  });
  const { data } = await github<
    Array<{
      number: number;
      body: string | null;
      user: { login: string } | null;
      base: { ref: string };
      head: { ref: string; repo: { full_name: string } | null };
    }>
  >(token, `/repos/${fullName}/pulls?${params}`);
  const pulls = data.filter(
    pr =>
      pr.head.ref === branch &&
      pr.head.repo?.full_name.toLowerCase() === fullName.toLowerCase(),
  );
  if (!pulls.length) {
    return null;
  }
  if (
    pulls.length !== 1 ||
    linkedSession(pulls[0].body) !== projectId ||
    pulls[0].user?.login !== `${await appSlug()}[bot]`
  ) {
    throw new Error(
      'This branch already has an open PR that cannot be matched to this session. Use a new agent branch.',
    );
  }
  return { number: pulls[0].number, base: pulls[0].base.ref };
}

type PublishedPull = {
  number: number;
  html_url: string;
  state: string;
  merged_at: string | null;
  draft: boolean;
};

/** Use the GitHub App identity for both opening a PR and updating its description. */
export async function publishPullRequest(
  fullName: string,
  input: { title: string; body: string } & (
    { number: number } | { head: string; base: string; draft?: boolean }
  ),
) {
  const path = `/repos/${fullName}/pulls`;
  const update = 'number' in input;
  const { data } = await github<PublishedPull>(
    await repoInstallationToken(fullName),
    update ? `${path}/${input.number}` : path,
    {
      method: update ? 'PATCH' : 'POST',
      body: JSON.stringify(
        update ? { title: input.title, body: input.body } : input,
      ),
    },
  );
  return {
    number: data.number,
    url: data.html_url,
    state: restPullState(data),
  };
}
