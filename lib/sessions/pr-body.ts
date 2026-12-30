import { BRAND } from "@/lib/brand";

const SESSION_LINK = "<!-- session-link -->";

/**
 * The PR description with a link back to the session that wrote it, so a reviewer can see the
 * agent's steps; an earlier link is replaced, so updating the PR doesn't stack them.
 */
export function withSessionLink(body: string, projectId: string, appUrl = process.env.BETTER_AUTH_URL) {
  const text = body.split(SESSION_LINK)[0].trimEnd();
  const base = appUrl?.replace(/\/$/, "");
  if (!base) {
    return text;
  }
  return `${text}\n\n${SESSION_LINK}\n---\nOpened by ${BRAND.name} · [view the session](${base}/sessions/${projectId})`;
}
