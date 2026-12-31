import 'server-only';

import { createSign } from 'node:crypto';
import { decryptOAuthToken } from 'better-auth/oauth2';

import { auth } from '@/lib/auth';
import { HttpError } from '@/lib/http.server';
import prisma from '@/lib/prisma';
import type { GitHubAccount } from '@/lib/sessions/session-types';

import { github } from './client.server';

// Deployment dashboards can collapse PEM line breaks or escape them.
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

function appJwt() {
  const clientId = process.env.GITHUB_CLIENT_ID;
  const privateKey = process.env.GITHUB_APP_PRIVATE_KEY;
  if (!clientId || !privateKey) {
    throw new Error(
      'Set GITHUB_CLIENT_ID and GITHUB_APP_PRIVATE_KEY (see README).',
    );
  }
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  // Backdated a minute for clock skew; GitHub accepts at most ten minutes.
  const body = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ iat: now - 60, exp: now + 540, iss: clientId })}`;
  return `${body}.${createSign('RSA-SHA256').update(body).sign(pem(privateKey), 'base64url')}`;
}

let slug: Promise<string> | undefined;

export function appSlug() {
  slug ??= github<{ slug: string }>(appJwt(), '/app')
    .then(({ data }) => data.slug)
    .catch(error => {
      slug = undefined;
      throw error;
    });
  return slug;
}

export async function installUrl() {
  return `https://github.com/apps/${await appSlug()}/installations/new`;
}

interface InstallationToken {
  token: string;
  expires_at: string;
}
const publishingTokens = new Map<
  string,
  { token: Promise<string>; refreshAt: number }
>();

async function createPublishingToken(fullName: string) {
  const jwt = appJwt();
  const { data: installation } = await github<{ id: number }>(
    jwt,
    `/repos/${fullName}/installation`,
  );
  const { data } = await github<InstallationToken>(
    jwt,
    `/app/installations/${installation.id}/access_tokens`,
    {
      method: 'POST',
      body: {
        repositories: [fullName.split('/')[1]],
        permissions: { pull_requests: 'write' },
      },
    },
  );
  return data;
}

export function publishingToken(fullName: string) {
  const key = fullName.toLowerCase();
  const cached = publishingTokens.get(key);
  if (cached && cached.refreshAt > Date.now()) {
    return cached.token;
  }
  const token = createPublishingToken(fullName)
    .then(data => {
      entry.refreshAt = Date.parse(data.expires_at) - 5 * 60_000;
      return data.token;
    })
    .catch(error => {
      publishingTokens.delete(key);
      throw error;
    });
  const entry = { token, refreshAt: Infinity };
  publishingTokens.set(key, entry);
  return token;
}

const USER_TOKEN_MARGIN_MS = 30 * 60_000;

async function loadUserToken(userId: string) {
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
    throw new HttpError(409, "GitHub isn't connected. Connect it in Settings.");
  }
  if (
    !account.accessTokenExpiresAt ||
    account.accessTokenExpiresAt.getTime() - Date.now() > USER_TOKEN_MARGIN_MS
  ) {
    return decryptOAuthToken(account.accessToken, await auth.$context);
  }
  if (!account.refreshToken) {
    throw new HttpError(
      409,
      'GitHub needs to be connected again. Reconnect it in Settings.',
    );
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
    throw new HttpError(502, 'GitHub did not return a refreshed access token.');
  }
  return result.accessToken;
}

// GitHub refresh tokens are single-use. Share concurrent refreshes across route bundles.
const local = globalThis as typeof globalThis & {
  userTokens?: Map<string, Promise<string>>;
};
const userTokens = (local.userTokens ??= new Map<string, Promise<string>>());

export function userToken(userId: string) {
  let pending = userTokens.get(userId);
  if (!pending) {
    pending = loadUserToken(userId).finally(() => userTokens.delete(userId));
    userTokens.set(userId, pending);
  }
  return pending;
}

interface RawInstallation {
  id: number;
  account: { login: string; type: string } | null;
  repository_selection: string;
}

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

export async function listInstallations(userId: string) {
  return fetchInstallations(await userToken(userId));
}

export function optionalUserToken(userId: string) {
  return userToken(userId).catch(error => {
    if (error instanceof HttpError && error.status === 409) {
      return null;
    }
    throw error;
  });
}

/** Only a missing connection or a rejected user token should prompt the user to connect. */
export async function getGitHubAccount(
  userId: string,
): Promise<GitHubAccount | null> {
  const token = await optionalUserToken(userId);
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
      }>(token, `/repos/${fullName}`),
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
        body: { repository_ids: [repo.id], permissions: { contents: 'read' } },
      },
    );
    return data.token;
  };
}
