import 'server-only';

import { BRAND } from '@/lib/brand';
import { HttpError } from '@/lib/http.server';

interface GitHubError {
  message?: string;
  errors?: Array<string | { message?: string }>;
}

async function requestError(response: Response) {
  const { status } = response;
  const body: GitHubError | null = await response.json().catch(() => null);
  if (status === 401) {
    return new HttpError(
      status,
      'GitHub no longer accepts this connection. Reconnect GitHub in Settings.',
    );
  }
  if (status === 404) {
    return new HttpError(
      status,
      `Not found on GitHub, or ${BRAND.name} isn't installed on it.`,
    );
  }
  const errors =
    body?.errors?.map(error =>
      typeof error === 'string' ? error : error.message,
    ) ?? [];
  const message = [
    `GitHub request failed (${status})`,
    body?.message,
    ...errors,
  ]
    .filter(Boolean)
    .join(': ');
  return new HttpError(
    [403, 409, 422].includes(status) ? status : 502,
    message,
  );
}

interface GitHubRequest {
  method?: 'POST' | 'PUT' | 'PATCH';
  body?: object;
  signal?: AbortSignal;
}

export async function github<T>(
  token: string,
  path: string,
  { method, body, signal }: GitHubRequest = {},
): Promise<{ data: T; headers: Headers }> {
  const timeout = AbortSignal.timeout(20_000);
  const response = await fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2026-03-10',
      'User-Agent': `${BRAND.slug}-app`,
      ...(body && { 'Content-Type': 'application/json' }),
    },
    body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok) {
    throw await requestError(response);
  }
  const data = response.status === 204 ? null : await response.json();
  return { data, headers: response.headers };
}

export async function githubGraphql<T>(
  token: string,
  query: string,
  variables: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<T> {
  const { data: result } = await github<{
    data?: T | null;
    errors?: Array<{ message: string; type?: string }>;
  }>(token, '/graphql', { method: 'POST', body: { query, variables }, signal });
  const error = result.errors?.[0];
  if (error) {
    const status =
      error.type === 'NOT_FOUND' ? 404 : error.type === 'FORBIDDEN' ? 403 : 502;
    throw new HttpError(
      status,
      error.message || 'GitHub GraphQL request failed',
    );
  }
  if (result.data == null) {
    throw new HttpError(502, 'Empty GitHub GraphQL response');
  }
  return result.data;
}

export function gitAuthHeader(token: string) {
  return `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`;
}
