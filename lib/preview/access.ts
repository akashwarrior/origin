import { randomBytes } from 'node:crypto';
import { previewOrigin, type PreviewConfig, type Target } from './target.ts';

export type PreviewStore = {
  get(key: string): Promise<string | null>;
  getDel(key: string): Promise<string | null>;
  set(key: string, value: string, options: { EX: number }): Promise<unknown>;
};

type Challenge = { verifier: string; target: Target; path: string };
export type Grant = { sessionId: string; target: Target };
const opaqueId = () => randomBytes(32).toString('hex');
export const isPreviewId = (id: string) => /^[a-f0-9]{64}$/.test(id);
export const callbackPath = '/.origin/authorize';

export function previewCookies(config: PreviewConfig) {
  const secure = config.domain.protocol === 'https:';
  const prefix = secure ? '__Host-origin-preview' : 'origin-preview';
  const cookie = (key: string, value: string, seconds: number) =>
    `${key}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${secure ? '; Secure' : ''}`;
  return { verifier: prefix + '-verifier', grant: prefix, cookie };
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
    { EX: 600 },
  );
  return {
    location: new URL('/preview/' + id, config.app).href,
    cookie: cookies.cookie(cookies.verifier, verifier, 600),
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
  const origin = previewOrigin(target, config);
  if (!(await canOpen(target)) || !(await store.getDel(key))) {
    return null;
  }
  const code = opaqueId();
  await store.set(
    `preview:code:${origin}:${verifier}:${code}`,
    JSON.stringify({ sessionId, path }),
    {
      EX: 60,
    },
  );
  return { location: `${origin}${callbackPath}?code=${code}`, target };
}

export async function redeemPreview(
  store: PreviewStore,
  config: PreviewConfig,
  target: Target,
  verifier: string,
  code: string,
) {
  if (!isPreviewId(verifier) || !isPreviewId(code)) {
    return null;
  }
  const origin = previewOrigin(target, config);
  const raw = await store.getDel(`preview:code:${origin}:${verifier}:${code}`);
  if (!raw) {
    return null;
  }
  const { sessionId, path } = JSON.parse(raw);
  const grant = opaqueId();
  const cookies = previewCookies(config);
  await store.set(`preview:grant:${origin}:${grant}`, sessionId, { EX: 3600 });
  return {
    location: origin + path,
    cookies: [
      cookies.cookie(cookies.grant, grant, 3600),
      cookies.cookie(cookies.verifier, '', 0),
    ],
  };
}

export async function readGrant(
  store: PreviewStore,
  config: PreviewConfig,
  target: Target,
  key: string,
): Promise<Grant | null> {
  if (!isPreviewId(key)) {
    return null;
  }
  const sessionId = await store.get(
    `preview:grant:${previewOrigin(target, config)}:${key}`,
  );
  return sessionId ? { sessionId, target } : null;
}
