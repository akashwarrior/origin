import { BRAND } from '@/lib/brand';

const SESSION_LINK = '<!-- session-link -->';

/**
 * The PR description with a link back to the session that wrote it, so a reviewer can see the
 * agent's steps; an earlier link is replaced, so updating the PR doesn't stack them.
 */
export function withSessionLink(
  body: string,
  projectId: string,
  appUrl = process.env.BETTER_AUTH_URL,
) {
  const text = body.split(SESSION_LINK)[0].trimEnd();
  const base = appUrl?.replace(/\/$/, '');
  if (!base) {
    return text;
  }
  return `${text}\n\n${SESSION_LINK}\n---\nOpened by ${BRAND.name} · [view the session](${base}/sessions/${projectId})`;
}

/** The body is editable. This is only a hint until the saved publish result matches. */
export function linkedSession(
  body: string | null,
  appUrl = process.env.BETTER_AUTH_URL,
) {
  const base = appUrl?.replace(/\/$/, '');
  if (!base || !body) {
    return null;
  }
  const footer = body.split(SESSION_LINK).at(1);
  const target = footer?.split(`[view the session](${base}/sessions/`).at(1);
  return target?.match(/^([a-zA-Z0-9_-]{1,64})\)/)?.[1] ?? null;
}
