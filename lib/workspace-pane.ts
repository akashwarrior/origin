/**
 * The session's right pane remembers itself in cookies, like the left sidebar: whether it is open
 * and which tabs it has (one cookie per session), and its width (one for all sessions). The session
 * page reads them on the server, so a reload renders the pane as it was.
 */

export const PANE_WIDTH_COOKIE = 'pane_width';
const MAX_AGE = 60 * 60 * 24 * 30;
const MAX_COOKIE_BYTES = 4096;
const MAX_TABS = 12;

export const paneCookieName = (sessionId: string) => `pane_${sessionId}`;

export type PaneState = {
  open: boolean;
  /** Each tab as `kind` or `kind:ref` (e.g. `file:src/a.ts`, `subagent:<thread id>`). */
  tabs: string[];
  /** Index of the active tab. */
  active: number;
};

const EMPTY_PANE: PaneState = { open: false, tabs: [], active: 0 };

export function parsePaneState(value: string | undefined): PaneState {
  if (!value) {
    return EMPTY_PANE;
  }
  try {
    const parsed = JSON.parse(decodeURIComponent(value)) as Partial<PaneState>;
    const tabs = Array.isArray(parsed.tabs)
      ? parsed.tabs
          .filter((tab): tab is string => typeof tab === 'string')
          .slice(0, MAX_TABS)
      : [];
    const active =
      typeof parsed.active === 'number' &&
      Number.isInteger(parsed.active) &&
      parsed.active >= 0 &&
      parsed.active < tabs.length
        ? parsed.active
        : 0;
    return { open: parsed.open === true && tabs.length > 0, tabs, active };
  } catch {
    return EMPTY_PANE;
  }
}

function paneCookie(name: string, value: string, path: string) {
  return `${name}=${value}; path=${path}; max-age=${MAX_AGE}; samesite=lax`;
}

export function savePaneState(sessionId: string, state: PaneState) {
  const name = paneCookieName(sessionId);
  const path = `/sessions/${encodeURIComponent(sessionId)}`;
  const start = Math.max(0, state.active + 1 - MAX_TABS);
  const tabs = state.tabs.slice(start, start + MAX_TABS);
  let active = state.active - start;
  // Keep the active tab and trim distant tabs until the entire encoded cookie fits.
  const encode = () =>
    paneCookie(
      name,
      encodeURIComponent(JSON.stringify({ open: state.open, tabs, active })),
      path,
    );
  let value = encode();
  while (value.length > MAX_COOKIE_BYTES && tabs.length > 1) {
    if (active >= tabs.length - active) {
      tabs.shift();
      active--;
    } else {
      tabs.pop();
    }
    value = encode();
  }
  // Even a single deeply nested path can exceed the limit.
  if (value.length > MAX_COOKIE_BYTES) {
    tabs[0] = 'files';
    value = encode();
  }
  document.cookie = value;
}

export function parsePaneWidth(value: string | undefined) {
  const width = Number(value);
  return Number.isFinite(width) && width >= 360 ? Math.round(width) : null;
}

export function savePaneWidth(width: number) {
  document.cookie = paneCookie(
    PANE_WIDTH_COOKIE,
    String(Math.round(width)),
    '/sessions',
  );
}
