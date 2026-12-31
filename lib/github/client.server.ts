import 'server-only';

import { BRAND } from '@/lib/brand';
import { HttpError } from '@/lib/http.server';

const API = 'https://api.github.com';

/** A GitHub REST call with `token` (a user or installation token); errors become an HttpError the user can read. */
export async function github<T>(
  token: string,
  path: string,
  init: RequestInit = {},
): Promise<{ data: T; headers: Headers }> {
  const response = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': `${BRAND.slug}-app`,
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...init.headers,
    },
    signal: init.signal ?? AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      message?: string;
      errors?: Array<{ message?: string }>;
    } | null;
    const detail = [
      body?.message,
      ...(body?.errors ?? []).map(error => error.message),
    ]
      .filter(Boolean)
      .join(': ');
    throw new HttpError(
      [401, 403, 404, 409].includes(response.status) ? response.status : 502,
      response.status === 401
        ? 'GitHub no longer accepts this connection. Reconnect GitHub in Settings.'
        : response.status === 404
          ? `Not found on GitHub, or ${BRAND.name} isn't installed on it.`
          : `GitHub request failed (${response.status})${detail ? `: ${detail}` : ''}`,
    );
  }
  return {
    data: (response.status === 204 ? null : await response.json()) as T,
    headers: response.headers,
  };
}

/** A GitHub GraphQL call with `token`; GraphQL-level errors become HttpErrors. */
export async function githubGraphql<T>(
  token: string,
  query: string,
  variables: Record<string, unknown> = {},
  signal?: AbortSignal,
): Promise<T> {
  const { data } = await github<{
    data?: T | null;
    errors?: Array<{ message?: string; type?: string }>;
  }>(token, '/graphql', {
    method: 'POST',
    body: JSON.stringify({ query, variables }),
    signal,
  });
  const firstError = data.errors?.[0];
  if (firstError) {
    const status =
      firstError.type === 'NOT_FOUND'
        ? 404
        : firstError.type === 'FORBIDDEN'
          ? 403
          : 502;
    throw new HttpError(
      status,
      firstError.message || 'GitHub GraphQL request failed',
    );
  }
  if (data.data == null) {
    throw new HttpError(502, 'Empty GitHub GraphQL response');
  }
  return data.data;
}

/** The Basic credential git sends over HTTPS. Only the trusted backend Git process receives it. */
export function gitAuthHeader(token: string) {
  return `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`;
}
