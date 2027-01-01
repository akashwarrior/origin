import { randomBytes } from 'node:crypto';

import { previewOrigin, type PreviewConfig, type Target } from './target';

export interface PreviewStore {
  get(key: string): Promise<string | null>;
  getDel(key: string): Promise<string | null>;
  set(key: string, value: string, options: { EX: number }): Promise<unknown>;
}

interface Challenge {
  verifier: string;
  target: Target;
  path: string;
}

export interface Grant {
  sessionId: string;
  target: Target;
}

export interface PreviewDependencies {
  config: PreviewConfig;
  store: () => Promise<PreviewStore>;
  active: (grant: Grant) => Promise<{ sandboxId: string | null } | null>;
}

const CHALLENGE_SECONDS = 600;
const CODE_SECONDS = 60;
const GRANT_SECONDS = 3600;

const opaqueId = () => randomBytes(32).toString('hex');
export const isPreviewId = (id: string) => /^[a-f0-9]{64}$/.test(id);
export const CALLBACK_PATH = '/.origin/authorize';

export function previewCookies(config: PreviewConfig) {
  const secure = config.domain.protocol === 'https:';
  const prefix = secure ? '__Host-origin-preview' : 'origin-preview';
  const cookie = (key: string, value: string, seconds: number) =>
    `${key}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${secure ? '; Secure' : ''}`;
  return {
    verifier: prefix + '-verifier',
    grant: prefix,
    frame: prefix + '-frame',
    cookie,
  };
}

export async function beginPreview(
  store: PreviewStore,
  config: PreviewConfig,
  target: Target,
  path: string,
) {
  const id = opaqueId();
  const verifier = opaqueId();
  const cookies = previewCookies(config);
  await store.set(
    'preview:request:' + id,
    JSON.stringify({ verifier, target, path }),
    { EX: CHALLENGE_SECONDS },
  );
  return {
    location: new URL('/preview/' + id, config.app).href,
    cookies: [cookies.cookie(cookies.verifier, verifier, CHALLENGE_SECONDS)],
  };
}

// Only the signed-in app can issue a code. A separate host-only cookie binds it to the requesting browser.
export async function authorizePreview(
  store: PreviewStore,
  config: PreviewConfig,
  id: string,
  sessionId: string,
  canOpen: (target: Target) => Promise<boolean>,
) {
  if (!isPreviewId(id)) {
    return null;
  }
  const key = 'preview:request:' + id;
  const raw = await store.get(key);
  if (!raw) {
    return null;
  }
  const { target, path, verifier }: Challenge = JSON.parse(raw);
  if (!(await canOpen(target)) || !(await store.getDel(key))) {
    return null;
  }
  return issuePreview(store, config, target, path, sessionId, verifier);
}

export async function issuePreview(
  store: PreviewStore,
  config: PreviewConfig,
  target: Target,
  path: string,
  sessionId: string,
  verifier = 'frame',
) {
  const origin = previewOrigin(target, config);
  const code = opaqueId();
  await store.set(
    `preview:code:${origin}:${verifier}:${code}`,
    JSON.stringify({ sessionId, path }),
    { EX: CODE_SECONDS },
  );
  return { location: `${origin}${CALLBACK_PATH}?code=${code}`, target };
}

function grantKey(origin: string, grant: string) {
  return `preview:grant:${origin}:${grant}`;
}

export async function redeemPreview(
  store: PreviewStore,
  config: PreviewConfig,
  target: Target,
  verifier: string,
  code: string,
) {
  if ((verifier !== 'frame' && !isPreviewId(verifier)) || !isPreviewId(code)) {
    return null;
  }
  const origin = previewOrigin(target, config);
  const raw = await store.getDel(`preview:code:${origin}:${verifier}:${code}`);
  if (!raw) {
    return null;
  }
  const { sessionId, path }: { sessionId: string; path: string } =
    JSON.parse(raw);
  const grant = opaqueId();
  const cookies = previewCookies(config);
  await store.set(grantKey(origin, grant), sessionId, {
    EX: GRANT_SECONDS,
  });
  return {
    location: origin + path,
    cookies:
      verifier === 'frame'
        ? [
            `${cookies.frame}=${grant}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=${GRANT_SECONDS}`,
          ]
        : [
            cookies.cookie(cookies.grant, grant, GRANT_SECONDS),
            cookies.cookie(cookies.verifier, '', 0),
          ],
  };
}

// A page can load many assets at once. Share a lookup only until it settles.
export function createGrantCheck({
  store,
  active,
  config,
}: PreviewDependencies) {
  const pending = new Map<string, ReturnType<typeof active>>();

  async function lookup(key: string, target: Target) {
    const redis = await store();
    const sessionId = await redis.get(key);
    return sessionId ? active({ sessionId, target }) : null;
  }

  return (target: Target, grant: string) => {
    if (!isPreviewId(grant)) {
      return Promise.resolve(null);
    }
    const key = grantKey(previewOrigin(target, config), grant);
    let check = pending.get(key);
    if (!check) {
      check = lookup(key, target).finally(() => pending.delete(key));
      pending.set(key, check);
    }
    return check;
  };
}
