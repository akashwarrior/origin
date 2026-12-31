import { runProcess } from './process.ts';
import type { Browser, CDPSession, Page } from 'playwright-core';

import type {
  BrowserHost,
  BrowserLogEntry,
  BrowserPageState,
  BrowserScreenshot,
} from '@/ai/environment';
import type {
  BrowserAction,
  BrowserFrame,
  BrowserStatus,
  BrowserStreamEvent,
  BrowserViewport,
} from '../browser-protocol';
import type { ElementRect, InspectedElement } from '../session-types';

const BROWSER_VIEWPORT = { width: 1280, height: 800 };
const INTERNAL_CDP_PORT = 9223;
const MAX_LOGS = 80;
const SNAPSHOT_LIMIT = 12_000;
/** What a Playwright script's return value or failure may put in the agent's context. */
const RUN_RESULT_LIMIT = 16_000;
const RUN_ERROR_LIMIT = 4_000;
const RUN_TIMEOUT_MS = 30_000;

type SessionBrowser = {
  browser: Browser;
  page: Page;
  cdp: CDPSession;
  viewport: BrowserViewport;
  logs: BrowserLogEntry[];
  listeners: Set<(event: BrowserStreamEvent) => void>;
  screencasting: boolean;
  lastFrame: BrowserFrame | null;
  url: string;
  title: string;
  closed: boolean;
};

let current: SessionBrowser | undefined;
let pending: Promise<SessionBrowser> | undefined;

function normalizeUrl(raw: string) {
  const trimmed = raw.trim();
  if (!trimmed) {
    return 'about:blank';
  }
  if (/^(?:https?|about):/i.test(trimmed)) {
    return trimmed;
  }
  if (
    /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?::\d+)?(?:\/|$)/i.test(trimmed)
  ) {
    return `http://${trimmed}`;
  }
  return `https://${trimmed}`;
}

async function cdpReady() {
  try {
    const res = await fetch(
      `http://127.0.0.1:${INTERNAL_CDP_PORT}/json/version`,
      {
        signal: AbortSignal.timeout(1_200),
      },
    );
    return res.ok;
  } catch {
    return false;
  }
}

async function startContainerChromium(
  executablePath: string,
  signal?: AbortSignal,
) {
  if (await cdpReady()) {
    return;
  }
  const launchScript = `
    set -e
    mkdir -p /tmp/agent/chrome-profile
    if [ ! -x "$CHROME" ]; then
      CHROME=$(command -v chromium || command -v chromium-browser || command -v google-chrome || true)
    fi
    if [ -z "$CHROME" ]; then
      echo "Chromium binary not found in machine image" >&2
      exit 1
    fi
    if ! curl -fsS http://127.0.0.1:${INTERNAL_CDP_PORT}/json/version >/dev/null 2>&1; then
      setsid "$CHROME" \\
        --headless=new \\
        --no-sandbox \\
        --disable-setuid-sandbox \\
        --disable-dev-shm-usage \\
        --use-gl=angle \\
        --use-angle=swiftshader \\
        --enable-unsafe-swiftshader \\
        --ignore-gpu-blocklist \\
        --enable-webgl \\
        --autoplay-policy=no-user-gesture-required \\
        --disable-background-networking \\
        --disable-sync \\
        --no-first-run \\
        --no-default-browser-check \\
        --remote-debugging-port=${INTERNAL_CDP_PORT} \\
        --user-data-dir=/tmp/agent/chrome-profile \\
        --window-size=${BROWSER_VIEWPORT.width},${BROWSER_VIEWPORT.height} \\
        about:blank >/tmp/agent/chrome.log 2>&1 </dev/null &
    fi
  `;
  const started = await runProcess('bash', ['-c', launchScript], {
    env: { CHROME: executablePath },
    timeoutMs: 20_000,
    signal,
  });
  if (started.exitCode !== 0) {
    throw new Error(
      started.stderr.trim() ||
        'Failed to start Chromium inside the session machine.',
    );
  }
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    if (await cdpReady()) {
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(
    'Timed out waiting for Chromium to start inside the session machine.',
  );
}

function pushLog(session: SessionBrowser, entry: BrowserLogEntry) {
  session.logs.push(entry);
  if (session.logs.length > MAX_LOGS) {
    session.logs.splice(0, session.logs.length - MAX_LOGS);
  }
}

function browserStatus(session: SessionBrowser): BrowserStatus {
  return {
    type: 'status',
    url: session.url,
    title: session.title,
    ...session.viewport,
  };
}

function emitStatus(session: SessionBrowser) {
  const event = browserStatus(session);
  for (const listener of session.listeners) {
    listener(event);
  }
}

function emitFrame(session: SessionBrowser, frame: BrowserFrame) {
  session.lastFrame = frame;
  for (const listener of session.listeners) {
    listener(frame);
  }
}

async function emitImmediateFrame(session: SessionBrowser) {
  if (session.closed || session.listeners.size === 0) {
    return;
  }
  try {
    const buffer = await session.page.screenshot({ type: 'jpeg', quality: 82 });
    if (session.closed) {
      return;
    }
    emitFrame(session, {
      type: 'frame',
      data: buffer.toString('base64'),
      ...session.viewport,
    });
  } catch {
    // Ignore transient screenshot errors during navigation.
  }
}

async function syncScreencast(session: SessionBrowser, restart = false) {
  if (session.closed) {
    return;
  }
  const want = session.listeners.size > 0;
  if (!restart && want === session.screencasting) {
    return;
  }
  try {
    if (session.screencasting) {
      await session.cdp.send('Page.stopScreencast').catch(() => undefined);
      session.screencasting = false;
    }
    if (want) {
      session.screencasting = true;
      await session.cdp.send('Page.startScreencast', {
        format: 'jpeg',
        quality: 82,
        maxWidth: session.viewport.width,
        maxHeight: session.viewport.height,
        everyNthFrame: 1,
      });
    }
  } catch {
    session.screencasting = false;
  }
}

async function connectSessionBrowser(
  signal?: AbortSignal,
): Promise<SessionBrowser> {
  // Docker ships Playwright. Daytona only needs it when a browser is actually opened.
  if (process.env.ORIGIN_PLAYWRIGHT) {
    const setup = await runProcess(
      'bash',
      [
        '-ec',
        `
      if ! command -v chromium >/dev/null; then
        apt-get update -qq
        DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends chromium fonts-liberation fonts-noto-color-emoji
      fi
      marker="$HOME/.local/.origin-playwright"
      if [ "$(cat "$marker" 2>/dev/null || true)" != "$ORIGIN_PLAYWRIGHT" ] || [ ! -f "$NODE_PATH/playwright-core/package.json" ]; then
        npm install -g --prefix "$HOME/.local" --no-audit --no-fund --ignore-scripts --fetch-retries=1 "$ORIGIN_PLAYWRIGHT"
        echo "$ORIGIN_PLAYWRIGHT" > "$marker"
      fi
    `,
      ],
      { signal, timeoutMs: 120_000 },
    );
    if (setup.exitCode !== 0) {
      throw new Error('Could not install Playwright in the workspace.');
    }
  }
  const { chromium } = await import('playwright-core');
  await startContainerChromium(chromium.executablePath(), signal);
  const browser = await chromium.connectOverCDP(
    `http://127.0.0.1:${INTERNAL_CDP_PORT}`,
    { timeout: 15_000 },
  );
  const context =
    browser.contexts()[0] ??
    (await browser.newContext({ viewport: BROWSER_VIEWPORT }));
  const page = context.pages()[0] ?? (await context.newPage());
  const viewport = { ...BROWSER_VIEWPORT };
  await page.setViewportSize(viewport);
  const cdp = await context.newCDPSession(page);

  const session: SessionBrowser = {
    browser,
    page,
    cdp,
    viewport,
    logs: [],
    listeners: new Set(),
    screencasting: false,
    lastFrame: null,
    url: page.url(),
    title: await page.title().catch(() => ''),
    closed: false,
  };

  page.on('console', message => {
    const type = message.type();
    const level: BrowserLogEntry['level'] =
      type === 'error'
        ? 'error'
        : type === 'warning'
          ? 'warn'
          : type === 'info'
            ? 'info'
            : 'log';
    pushLog(session, {
      level,
      text: message.text().slice(0, 600),
      at: Date.now(),
    });
  });
  page.on('pageerror', error => {
    pushLog(session, {
      level: 'pageerror',
      text: String(error.message || error).slice(0, 600),
      at: Date.now(),
    });
  });
  page.on('requestfailed', req => {
    pushLog(session, {
      level: 'network',
      text: `FAILED ${req.method()} ${req.url()} (${req.failure()?.errorText ?? 'failed'})`,
      at: Date.now(),
    });
  });
  page.on('response', res => {
    if (res.status() >= 400) {
      pushLog(session, {
        level: 'network',
        text: `${res.status()} ${res.request().method()} ${res.url()}`,
        at: Date.now(),
      });
    }
  });
  page.on('framenavigated', frame => {
    if (frame !== page.mainFrame()) {
      return;
    }
    session.url = page.url();
    void page
      .title()
      .then(title => {
        session.title = title;
        emitStatus(session);
      })
      .catch(() => emitStatus(session));
  });

  cdp.on(
    'Page.screencastFrame',
    (payload: {
      data: string;
      sessionId: number;
      metadata: { deviceWidth: number; deviceHeight: number };
    }) => {
      void cdp
        .send('Page.screencastFrameAck', { sessionId: payload.sessionId })
        .catch(() => undefined);
      if (session.closed) {
        return;
      }
      const width = payload.metadata.deviceWidth || session.viewport.width;
      const height = payload.metadata.deviceHeight || session.viewport.height;
      emitFrame(session, { type: 'frame', data: payload.data, width, height });
    },
  );

  browser.on('disconnected', () => {
    if (session.closed) {
      return;
    }
    session.closed = true;
    if (current === session) {
      current = undefined;
    }
    for (const listener of session.listeners) {
      listener({ type: 'closed' });
    }
    session.listeners.clear();
  });

  current = session;
  return session;
}

export function ensureBrowser(signal?: AbortSignal) {
  if (current?.browser.isConnected()) {
    return Promise.resolve(current);
  }
  return (pending ??= connectSessionBrowser(signal).finally(() => {
    pending = undefined;
  }));
}

export function status() {
  return current
    ? { url: current.url, title: current.title, logs: current.logs.slice(-40) }
    : null;
}

async function closeBrowser() {
  const session = current;
  if (!session) {
    return;
  }
  await session.cdp.send('Browser.close').catch(() => undefined);
  await session.browser.close().catch(() => undefined);
}

/** Subscribes a live Browser tab to screencast frames and URL/title updates. */
export function subscribeBrowser(
  session: SessionBrowser,
  initialUrl: string | undefined,
  listener: (event: BrowserStreamEvent) => void,
) {
  session.listeners.add(listener);
  listener(browserStatus(session));
  if (session.lastFrame) {
    listener(session.lastFrame);
  } else {
    void emitImmediateFrame(session);
  }
  void syncScreencast(session);
  if (initialUrl && session.url === 'about:blank') {
    void session.page
      .goto(initialUrl, { waitUntil: 'domcontentloaded', timeout: 15000 })
      .catch(() => undefined);
  }
  return () => {
    session.listeners.delete(listener);
    void syncScreencast(session);
  };
}

async function readPageState(
  session: SessionBrowser,
): Promise<BrowserPageState> {
  const url = session.page.url();
  const title = await session.page.title().catch(() => '');
  session.url = url;
  session.title = title;
  emitStatus(session);

  let snapshot = '';
  try {
    snapshot = await session.page
      .locator('body')
      .ariaSnapshot({ timeout: 5_000 });
  } catch {
    snapshot = await session.page
      .evaluate(() => document.body?.innerText ?? '')
      .catch(() => '');
  }
  if (snapshot.length > SNAPSHOT_LIMIT) {
    snapshot = `${snapshot.slice(0, SNAPSHOT_LIMIT)}\n…[truncated]`;
  }
  const recentErrors = session.logs
    .filter(
      entry =>
        entry.level === 'error' ||
        entry.level === 'pageerror' ||
        entry.level === 'network',
    )
    .slice(-10)
    .map(entry => `[${entry.level}] ${entry.text}`);
  return { url, title, snapshot: snapshot || '(empty page)', recentErrors };
}

/** Inspects the DOM element at viewport CSS coordinates `(x, y)` for the visual selector overlay. */
async function inspectElementAt(
  page: Page,
  x: number,
  y: number,
): Promise<InspectedElement | null> {
  return page.evaluate(
    ({ px, py }) => {
      const el = document.elementFromPoint(px, py);
      if (!(el instanceof Element) || el === document.documentElement) {
        return null;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        return null;
      }

      let selector = '';
      for (let cur: Element | null = el; cur; cur = cur.parentElement) {
        const suffix = selector ? ' > ' + selector : '';
        if (cur.id) {
          const byId = '#' + CSS.escape(cur.id);
          if (document.querySelectorAll(byId).length === 1) {
            selector = byId + suffix;
            break;
          }
        }
        let part = CSS.escape(cur.localName);
        if (cur.parentElement) {
          const tag = cur.localName;
          const siblings = Array.from(cur.parentElement.children).filter(
            child => child.localName === tag,
          );
          if (siblings.length > 1) {
            part += ':nth-of-type(' + (siblings.indexOf(cur) + 1) + ')';
          }
        }
        selector = part + suffix;
        if (cur === document.body || selector.length > 500) {
          break;
        }
      }
      if (selector.length > 500) {
        return null;
      }
      const matches = document.querySelectorAll(selector);
      if (matches.length !== 1 || matches[0] !== el) {
        return null;
      }

      const cs = window.getComputedStyle(el);
      const tag = el.tagName.toLowerCase();
      const isMedia =
        tag === 'img' ||
        tag === 'svg' ||
        tag === 'video' ||
        tag === 'canvas' ||
        tag === 'picture';

      let componentHint: string | undefined;
      for (const key of Object.keys(el)) {
        if (
          key.startsWith('__reactFiber$') ||
          key.startsWith('__reactInternalInstance$')
        ) {
          type Fiber = {
            type?: unknown;
            _debugOwner?: Fiber;
            return?: Fiber;
            _debugSource?: { fileName?: string; lineNumber?: number };
          };
          let fiber = (el as unknown as Record<string, Fiber | undefined>)[key];
          for (let depth = 0; fiber && depth < 12; depth++) {
            const fn = fiber.type as
              { displayName?: string; name?: string } | undefined;
            const name =
              typeof fiber.type === 'function'
                ? fn?.displayName || fn?.name
                : undefined;
            if (name && /^[A-Z]/.test(name)) {
              const src = fiber._debugSource?.fileName
                ? ` (${fiber._debugSource.fileName}:${fiber._debugSource.lineNumber ?? 1})`
                : '';
              componentHint = `${name}${src}`;
              break;
            }
            fiber = fiber._debugOwner ?? fiber.return;
          }
          break;
        }
      }

      const text = (el.textContent ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 140);
      return {
        rect: {
          x: Math.round(rect.left),
          y: Math.round(rect.top),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        },
        tagName: tag,
        selector,
        text,
        isMedia,
        componentHint,
        styles: {
          fontFamily:
            cs.fontFamily.split(',')[0]?.replace(/["']/g, '').trim() ||
            'sans-serif',
          fontSize: cs.fontSize,
          color: cs.color,
          opacity: `${Math.round(Number.parseFloat(cs.opacity || '1') * 100)}%`,
          backgroundColor: cs.backgroundColor,
          objectFit: cs.objectFit || 'fill',
          width: `${Math.round(rect.width)}px`,
          height: `${Math.round(rect.height)}px`,
          minWidth: cs.minWidth === '0px' ? 'auto' : cs.minWidth,
        },
      };
    },
    { px: x, py: y },
  );
}

/** Passing null restores the original inline styles saved on the selected element. */
async function updateElementStyles(
  session: SessionBrowser,
  selector: string,
  styles: Record<string, string> | null,
): Promise<ElementRect | null> {
  const rect = await session.page.evaluate(
    ({ selector, styles }) => {
      const matches = document.querySelectorAll(selector);
      const el = matches[0];
      if (
        matches.length !== 1 ||
        !(el instanceof HTMLElement || el instanceof SVGElement)
      ) {
        return null;
      }
      const saved: Record<string, [string, string]> = JSON.parse(
        el.dataset.__originOrigStyle ?? '{}',
      );
      if (styles) {
        for (const [prop, value] of Object.entries(styles)) {
          if (!Object.hasOwn(saved, prop)) {
            saved[prop] = [
              el.style.getPropertyValue(prop),
              el.style.getPropertyPriority(prop),
            ];
          }
          el.style.setProperty(prop, value);
        }
        el.dataset.__originOrigStyle = JSON.stringify(saved);
      } else {
        for (const [prop, [value, priority]] of Object.entries(saved)) {
          el.style.setProperty(prop, value, priority);
        }
        delete el.dataset.__originOrigStyle;
      }
      const { left, top, width, height } = el.getBoundingClientRect();
      return {
        x: Math.round(left),
        y: Math.round(top),
        width: Math.round(width),
        height: Math.round(height),
      };
    },
    { selector, styles },
  );
  void emitImmediateFrame(session);
  return rect;
}

export async function handleUserBrowserAction(action: BrowserAction) {
  const session = await ensureBrowser();
  const { page } = session;
  if (action.type === 'inspect') {
    return { element: await inspectElementAt(page, action.x, action.y) };
  }
  if (action.type === 'style' || action.type === 'reset-style') {
    const styles = action.type === 'style' ? action.styles : null;
    return {
      rect: await updateElementStyles(session, action.selector, styles),
    };
  }
  switch (action.type) {
    case 'navigate':
      await page.goto(normalizeUrl(action.url), {
        waitUntil: 'domcontentloaded',
        timeout: 20_000,
      });
      break;
    case 'back':
      await page
        .goBack({ waitUntil: 'domcontentloaded', timeout: 10_000 })
        .catch(() => undefined);
      break;
    case 'forward':
      await page
        .goForward({ waitUntil: 'domcontentloaded', timeout: 10_000 })
        .catch(() => undefined);
      break;
    case 'reload':
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 15_000 });
      break;
    case 'resize': {
      const width = Math.max(360, Math.min(1920, Math.round(action.width)));
      const height = Math.max(320, Math.min(1200, Math.round(action.height)));
      if (
        width !== session.viewport.width ||
        height !== session.viewport.height
      ) {
        session.viewport = { width, height };
        await page.setViewportSize(session.viewport);
        await syncScreencast(session, true);
        void emitImmediateFrame(session);
      }
      break;
    }
    case 'click': {
      const { button = 'left', clickCount = 1 } = action;
      // Each browser event represents one press, including the second press of a double-click.
      await page.mouse.move(action.x, action.y);
      await page.mouse.down({ button, clickCount });
      await page.mouse.up({ button, clickCount });
      break;
    }
    case 'wheel':
      await page.mouse.move(action.x, action.y);
      await page.mouse.wheel(action.deltaX, action.deltaY);
      break;
    case 'key':
      await page.keyboard.press(action.key);
      break;
    case 'text':
      await page.keyboard.insertText(action.text);
      break;
  }
  session.url = page.url();
  session.title = await page.title().catch(() => '');
  emitStatus(session);
  return null;
}

async function captureJpeg(
  session: SessionBrowser,
  fullPage: boolean,
): Promise<Buffer> {
  try {
    return await session.page.screenshot({
      type: 'jpeg',
      quality: 82,
      fullPage,
      animations: 'allow',
      timeout: 12_000,
    });
  } catch (error) {
    if (session.closed) {
      throw error;
    }
    // Playwright's screenshot waits for `document.fonts.ready` and animation stability; fall back
    // directly to CDP capture when slow external fonts or continuous WebGL RAF loops stall it.
    const { data } = await session.cdp.send('Page.captureScreenshot', {
      format: 'jpeg',
      quality: 82,
      captureBeyondViewport: fullPage,
    });
    return Buffer.from(data, 'base64');
  }
}

async function captureAgentScreenshot(
  session: SessionBrowser,
  {
    fullPage = false,
    preferDesktop = true,
  }: { fullPage?: boolean; preferDesktop?: boolean } = {},
): Promise<BrowserScreenshot> {
  const prevViewport = session.page.viewportSize() ?? session.viewport;
  const resizedForShot =
    preferDesktop && prevViewport.width < BROWSER_VIEWPORT.width;
  if (resizedForShot) {
    await session.page.setViewportSize(BROWSER_VIEWPORT);
    await session.page
      .evaluate(
        () =>
          new Promise(r =>
            requestAnimationFrame(() => requestAnimationFrame(r)),
          ),
      )
      .catch(() => undefined);
  }
  try {
    const buffer = await captureJpeg(session, fullPage);
    const title = await session.page.title().catch(() => '');
    const url = session.page.url();
    session.url = url;
    session.title = title;
    return {
      url,
      title,
      mediaType: 'image/jpeg',
      base64: buffer.toString('base64'),
      width: session.viewport.width,
      height: session.viewport.height,
    };
  } finally {
    if (resizedForShot && !session.closed) {
      await session.page.setViewportSize(prevViewport).catch(() => undefined);
    }
    emitStatus(session);
    void emitImmediateFrame(session);
  }
}

async function navigateAndSettle(page: Page, url: string, settleMs = 0) {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25_000 });
  await page
    .waitForLoadState('load', { timeout: 6_000 })
    .catch(() => undefined);
  await page
    .waitForLoadState('networkidle', { timeout: 4_000 })
    .catch(() => undefined);
  if (settleMs > 0) {
    await page
      .evaluate(() =>
        Promise.race([
          document.fonts?.ready ?? Promise.resolve(),
          new Promise(resolve => setTimeout(resolve, 2_000)),
        ]),
      )
      .catch(() => undefined);
    await page.waitForTimeout(settleMs);
    await page
      .evaluate(
        () =>
          new Promise(resolve =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          ),
      )
      .catch(() => undefined);
  }
}

export const browserTools: Omit<BrowserHost, 'ports'> = {
  async open(url, signal) {
    const session = await ensureBrowser(signal);
    await navigateAndSettle(session.page, normalizeUrl(url));
    void emitImmediateFrame(session);
    return readPageState(session);
  },

  async preview({ url, title }, signal) {
    if (!url) {
      throw new Error(
        'No active web server found. Start a server or pass a port or url.',
      );
    }
    const session = await ensureBrowser(signal);
    await navigateAndSettle(session.page, normalizeUrl(url));
    void emitImmediateFrame(session);
    session.url = session.page.url();
    session.title =
      title?.trim() ||
      (await session.page.title().catch(() => '')) ||
      session.url;
    emitStatus(session);
    return { url: session.url, title: session.title };
  },

  async snapshot(signal) {
    const session = await ensureBrowser(signal);
    return readPageState(session);
  },

  async screenshot({
    url,
    fullPage = false,
    signal,
  } = {}): Promise<BrowserScreenshot> {
    const session = await ensureBrowser(signal);
    if (url?.trim()) {
      await navigateAndSettle(session.page, normalizeUrl(url), 800);
    }
    return captureAgentScreenshot(session, { fullPage, preferDesktop: true });
  },

  async run(
    script,
    { screenshot: capture = false, fullPage = false, signal } = {},
  ) {
    const session = await ensureBrowser(signal);
    // Execute the Playwright script strictly inside the sandboxed session container (never on the host).
    const runner = `
const { chromium } = require("playwright-core");
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const SENTINEL = "__ORIGIN_PW_RESULT__:";
(async () => {
  const browser = await chromium.connectOverCDP("http://127.0.0.1:${INTERNAL_CDP_PORT}", { timeout: 10000 });
  try {
    const context = browser.contexts()[0] ?? await browser.newContext();
    const page = context.pages()[0] ?? await context.newPage();
    const fn = new AsyncFunction("page", "context", "browser", process.env.PW_SCRIPT || "");
    const value = await fn(page, context, browser);
    let serialized;
    try {
      serialized = JSON.stringify(value);
    } catch {
      serialized = JSON.stringify(String(value));
    }
    const limit = ${RUN_RESULT_LIMIT};
    if (serialized?.length > limit) {
      serialized = JSON.stringify(serialized.slice(0, limit) + "…[" + (serialized.length - limit) + " more characters. Return less or write it to a file.]");
    }
    process.stdout.write("\\n" + SENTINEL + (serialized ?? "") + "\\n");
  } finally {
    await browser.close().catch(() => {});
  }
})().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
`;
    const result = await runProcess('node', ['-e', runner], {
      timeoutMs: RUN_TIMEOUT_MS,
      signal,
      env: { PW_SCRIPT: script },
    });
    if (result.exitCode !== 0) {
      const detail = (result.stderr || result.stdout).trim();
      throw new Error(
        detail ? detail.slice(-RUN_ERROR_LIMIT) : 'Playwright script failed.',
      );
    }
    const marker = '\n__ORIGIN_PW_RESULT__:';
    const idx = result.stdout.lastIndexOf(marker);
    if (idx < 0) {
      throw new Error(
        'Playwright did not return a complete result. Return less output.',
      );
    }
    const line = result.stdout.slice(idx + marker.length).split('\n', 1)[0];
    const value: unknown = line ? JSON.parse(line) : undefined;
    const actualViewport = session.page.viewportSize();
    if (
      actualViewport &&
      (actualViewport.width !== session.viewport.width ||
        actualViewport.height !== session.viewport.height)
    ) {
      session.viewport = actualViewport;
    }
    void emitImmediateFrame(session);
    const state = await readPageState(session);
    const screenshot = capture
      ? await captureAgentScreenshot(session, {
          fullPage,
          preferDesktop: !script.includes('setViewportSize'),
        })
      : undefined;
    return {
      ...state,
      ...(value !== undefined ? { value } : {}),
      ...(screenshot ? { screenshot } : {}),
    };
  },

  async console(signal) {
    const session = await ensureBrowser(signal);
    const title = await session.page.title().catch(() => '');
    return { url: session.page.url(), title, entries: [...session.logs] };
  },

  close: closeBrowser,
};
