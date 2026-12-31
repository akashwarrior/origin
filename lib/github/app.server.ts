import 'server-only';

import { createSign } from 'node:crypto';
import { decryptOAuthToken } from 'better-auth/oauth2';

import { auth } from '@/lib/auth';
import { HttpError } from '@/lib/http.server';
import prisma from '@/lib/prisma';

import type { GitHubAccount } from '@/lib/sessions/session-types';

import { github } from './client.server';

/**
 * The Origin GitHub App, optional: people sign in any way and connect GitHub when they want to work on
 * their repositories. Signing in with GitHub, or connecting it from Settings, goes through the app and
 * gives a user token (kept by better-auth, refreshed here); installing the app on an account says
 * which repositories Origin may use.
 * - User token: acts as the person (their reviews, comments, merges and authorized pushes).
 * - Installation token: acts as the app, `origin[bot]` (the pull requests the agent opens).
 */

/**
 * A PEM key however it was pasted into the environment: with real line breaks, with `\n`, or on one
 * line with none (some viewers join the lines). The base64 body is rewrapped at 64 characters.
 */
function pem(value: string) {
  const text = value.replace(/\\n/g, '\n').trim();
  const match = text.match(
    /-----BEGIN ([A-Z ]+)-----([\s\S]*?)-----END \1-----/,
  );
  if (!match) {
    return text;
  }
  const body = match[2].replace(/\s+/g, '');
  return `-----BEGIN ${match[1]}-----\n${body.match(/.{1,64}/g)?.join('\n') ?? ''}\n-----END ${match[1]}-----\n`;
}

function appConfig() {
  const clientId = process.env.GITHUB_CLIENT_ID;
  const privateKey = process.env.GITHUB_APP_PRIVATE_KEY;
  if (!clientId || !privateKey) {
    throw new Error(
      'Set GITHUB_CLIENT_ID and GITHUB_APP_PRIVATE_KEY (see README).',
    );
  }
  return { clientId, privateKey: pem(privateKey) };
}

const local = globalThis as typeof globalThis & {
  installationTokens?: Map<number, { token: string; expiresAt: number }>;
  pendingInstallationTokens?: Map<number, Promise<string>>;
  repoInstallations?: Map<string, number>;
  appSlug?: Promise<string>;
  userTokens?: Map<string, Promise<string>>;
};

/** The app's URL name (github.com/apps/<slug>), asked of GitHub once rather than configured. */
export function appSlug() {
  local.appSlug ??= github<{ slug: string }>(appJwt(), '/app')
    .then(({ data }) => data.slug)
    .catch(error => {
      local.appSlug = undefined;
      throw error;
    });
  return local.appSlug;
}

/** Where a person installs the app on their account or an organisation, choosing repositories. */
export async function installUrl() {
  return `https://github.com/apps/${await appSlug()}/installations/new`;
}

/** A short-lived JWT that proves the request comes from the app (RS256, issued by its client id). */
function appJwt() {
  const { clientId, privateKey } = appConfig();
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  // Backdated a minute for clock skew; GitHub accepts at most ten minutes.
  const body = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ iat: now - 60, exp: now + 540, iss: clientId })}`;
  return `${body}.${createSign('RSA-SHA256').update(body).sign(privateKey, 'base64url')}`;
}

const installationTokens = (local.installationTokens ??= new Map());
const pendingInstallationTokens = (local.pendingInstallationTokens ??=
  new Map());
const repoInstallations = (local.repoInstallations ??= new Map());

/** An installation token (it lasts an hour; a new one is made five minutes before that). */
function installationToken(installationId: number): Promise<string> {
  const cached = installationTokens.get(installationId);
  if (cached && cached.expiresAt - Date.now() > 5 * 60_000) {
    return Promise.resolve(cached.token);
  }
  const pending = pendingInstallationTokens.get(installationId);
  if (pending) {
    return pending;
  }
  const next = github<{ token: string; expires_at: string }>(
    appJwt(),
    `/app/installations/${installationId}/access_tokens`,
    { method: 'POST' },
  )
    .then(({ data }) => {
      installationTokens.set(installationId, {
        token: data.token,
        expiresAt: new Date(data.expires_at).getTime(),
      });
      return data.token;
    })
    .finally(() => pendingInstallationTokens.delete(installationId));
  pendingInstallationTokens.set(installationId, next);
  return next;
}

/** An installation token for the installation that covers `fullName` ("owner/name"). */
export async function repoInstallationToken(fullName: string) {
  const cached = repoInstallations.get(fullName);
  if (cached !== undefined) {
    // The app may have been reinstalled since (a new installation id): look it up again.
    const token = await installationToken(cached).catch(() => null);
    if (token) {
      return token;
    }
    repoInstallations.delete(fullName);
  }
  const { data } = await github<{ id: number }>(
    appJwt(),
    `/repos/${fullName}/installation`,
  );
  repoInstallations.set(fullName, data.id);
  return installationToken(data.id);
}

const NOT_CONNECTED = "GitHub isn't connected. Connect it in Settings.";
const RECONNECT =
  'GitHub needs to be connected again. Reconnect it in Settings.';

/** Refreshed this long before it expires, so a token handed to a long command (a push, a clone) stays valid through it. */
const USER_TOKEN_MARGIN_MS = 30 * 60_000;
const userTokens = (local.userTokens ??= new Map());

/**
 * The person's GitHub user token (it lasts eight hours), refreshed early. One refresh at a time per
 * person: GitHub refresh tokens work once, so a second refresh with the same one would fail.
 */
export function userToken(userId: string): Promise<string> {
  const pending = userTokens.get(userId);
  if (pending) {
    return pending;
  }
  const next = (async () => {
    const account = await prisma.account.findFirst({
      where: { userId, providerId: 'github' },
      select: {
        id: true,
        accessToken: true,
        accessTokenExpiresAt: true,
        refreshToken: true,
      },
    });
    if (!account?.accessToken) {
      throw new HttpError(409, NOT_CONNECTED);
    }
    const expiresAt = account.accessTokenExpiresAt?.getTime() ?? Infinity;
    if (expiresAt - Date.now() > USER_TOKEN_MARGIN_MS) {
      return decryptOAuthToken(account.accessToken, await auth.$context);
    }
    if (!account.refreshToken) {
      throw new HttpError(409, RECONNECT);
    }
    const result = await auth.api
      .refreshToken({ body: { accountId: account.id, userId } })
      .catch(() => {
        throw new HttpError(
          502,
          'Could not refresh GitHub access. Retry or reconnect GitHub in Settings.',
        );
      });
    if (!result?.accessToken) {
      throw new HttpError(
        502,
        'GitHub did not return a refreshed access token.',
      );
    }
    return result.accessToken;
  })().finally(() => userTokens.delete(userId));
  userTokens.set(userId, next);
  return next;
}

type RawInstallation = {
  id: number;
  account: { login: string; type: string } | null;
  repository_selection: string;
};

async function fetchInstallations(token: string) {
  const installations: RawInstallation[] = [];
  for (let page = 1; ; page++) {
    const { data, headers } = await github<{
      installations: RawInstallation[];
    }>(token, `/user/installations?per_page=100&page=${page}`);
    installations.push(...data.installations);
    if (!headers.get('link')?.includes('rel="next"')) {
      break;
    }
  }
  return installations.map(installation => ({
    id: installation.id,
    accountLogin: installation.account?.login ?? 'unknown',
    accountType: installation.account?.type ?? 'User',
    repositorySelection: installation.repository_selection,
  }));
}

/** The app's installations the person can use, as GitHub reports them now. */
export async function listInstallations(userId: string) {
  return fetchInstallations(await userToken(userId));
}

/** Only a missing connection or a rejected user token should prompt the user to connect. */
export async function getGitHubAccount(
  userId: string,
): Promise<GitHubAccount | null> {
  const token = await userToken(userId).catch(error => {
    if (error instanceof HttpError && error.status === 409) {
      return null;
    }
    throw error;
  });
  if (!token) {
    return null;
  }
  const [user, installations, url] = await Promise.allSettled([
    github<{ login: string; avatar_url: string }>(token, '/user'),
    fetchInstallations(token),
    installUrl(),
  ]);
  if (user.status === 'rejected') {
    if (user.reason instanceof HttpError && user.reason.status === 401) {
      return null;
    }
    throw user.reason;
  }
  if (installations.status === 'rejected') {
    throw installations.reason;
  }
  if (url.status === 'rejected') {
    throw url.reason;
  }
  installations.value.sort((a, b) =>
    a.accountLogin.localeCompare(b.accountLogin),
  );
  const { login, avatar_url } = user.value.data;
  return {
    login,
    avatarUrl: avatar_url,
    installations: installations.value,
    installUrl: url.value,
  };
}

/** Verify access during quota checks. Only issue the credential after the machine is reserved. */
export async function prepareRepositoryReader(
  userId: string,
  fullName: string,
) {
  const jwt = appJwt();
  const [{ data: repo }, { data: installation }] = await Promise.all([
    userToken(userId).then(token =>
      github<{
        id: number;
        full_name: string;
        permissions?: { pull?: boolean };
      }>(token, '/repos/' + fullName),
    ),
    github<{ id: number }>(jwt, `/repos/${fullName}/installation`),
  ]);
  if (
    repo.full_name.toLowerCase() !== fullName.toLowerCase() ||
    !repo.permissions?.pull
  ) {
    throw new HttpError(403, 'You do not have read access to this repository.');
  }
  return async function issueToken() {
    const { data } = await github<{ token: string }>(
      jwt,
      `/app/installations/${installation.id}/access_tokens`,
      {
        method: 'POST',
        body: JSON.stringify({
          repository_ids: [repo.id],
          permissions: { contents: 'read' },
        }),
      },
    );
    return data.token;
  };
}
