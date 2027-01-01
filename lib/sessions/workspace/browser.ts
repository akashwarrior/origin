import { runProcess } from './process.ts';
import type { Browser, CDPSession, Page } from 'playwright-core';

import type {
  BrowserHost,
  BrowserLogEntry,
  BrowserPageState,
  BrowserScreenshot,
} from '@/ai/environment';
const BROWSER_VIEWPORT = { width: 1280, height: 800 };
const INTERNAL_CDP_PORT = 9223;
const MAX_LOGS = 80;
const SNAPSHOT_LIMIT = 12_000;
/** What a Playwright script's return value or failure may put in the agent's context. */
const RUN_RESULT_LIMIT = 16_000;
const RUN_ERROR_LIMIT = 4_000;
const RUN_TIMEOUT_MS = 30_000;

interface SessionBrowser {
  browser: Browser;
  page: Page;
  cdp: CDPSession;
  logs: BrowserLogEntry[];
  url: string;
  title: string;
}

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
    ${process.argv.includes('--docker') ? 'origin-desktop' : ''}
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
        --ozone-platform=x11 --start-maximized \\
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
    env: { CHROME: executablePath, DISPLAY: process.env.DISPLAY || ':99' },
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

async function connectSessionBrowser(
  signal?: AbortSignal,
): Promise<SessionBrowser> {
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
  const cdp = await context.newCDPSession(page);

  const session: SessionBrowser = {
    browser,
    page,
    cdp,
    logs: [],
    url: page.url(),
    title: await page.title().catch(() => ''),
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
    if (frame === page.mainFrame()) {
      void pageInfo(session);
    }
  });
  function disconnect() {
    if (current === session) {
      current = undefined;
    }
  }
  browser.once('disconnected', disconnect);
  page.once('close', () => {
    disconnect();
    void browser.close().catch(() => undefined);
  });

  current = session;
  return session;
}

function ensureBrowser(signal?: AbortSignal) {
  if (current?.browser.isConnected()) {
    return Promise.resolve(current);
  }
  return (pending ??= connectSessionBrowser(signal).finally(() => {
    pending = undefined;
  }));
}

export function status() {
  return current ? { url: current.url, title: current.title } : null;
}

async function closeBrowser() {
  const session = current;
  if (!session) {
    return;
  }
  await session.cdp.send('Browser.close').catch(() => undefined);
  await session.browser.close().catch(() => undefined);
}

async function pageInfo(session: SessionBrowser) {
  const url = session.page.url();
  const title = await session.page.title().catch(() => '');
  session.url = url;
  session.title = title;
  return { url, title };
}

async function readPageState(
  session: SessionBrowser,
): Promise<BrowserPageState> {
  const { url, title } = await pageInfo(session);
  let snapshot: string;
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
    if (session.page.isClosed() || !session.browser.isConnected()) {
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
  const prevViewport = session.page.viewportSize() ?? BROWSER_VIEWPORT;
  const resizedForShot =
    preferDesktop && prevViewport.width < BROWSER_VIEWPORT.width;
  if (resizedForShot) {
    await session.page.setViewportSize(BROWSER_VIEWPORT);
    await nextPaint(session.page);
  }
  try {
    const buffer = await captureJpeg(session, fullPage);
    return {
      ...(await pageInfo(session)),
      mediaType: 'image/jpeg',
      base64: buffer.toString('base64'),
      ...(resizedForShot ? BROWSER_VIEWPORT : prevViewport),
    };
  } finally {
    if (resizedForShot && !session.page.isClosed()) {
      await session.page.setViewportSize(prevViewport).catch(() => undefined);
    }
  }
}

async function nextPaint(page: Page) {
  await page
    .evaluate(
      () =>
        new Promise<void>(resolve => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
          setTimeout(resolve, 500);
        }),
    )
    .catch(() => undefined);
}

async function navigate(page: Page, url: string) {
  await page.goto(normalizeUrl(url), {
    waitUntil: 'domcontentloaded',
    timeout: 25_000,
  });
  await page
    .waitForLoadState('load', { timeout: 6_000 })
    .catch(() => undefined);
  await nextPaint(page);
}

export const browserTools: Omit<BrowserHost, 'ports' | 'preview'> = {
  async open(url, signal) {
    const session = await ensureBrowser(signal);
    await navigate(session.page, url);

    return readPageState(session);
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
      await navigate(session.page, url);
    }
    return captureAgentScreenshot(session, { fullPage });
  },

  async run(
    script,
    { screenshot: capture = false, fullPage = false, signal } = {},
  ) {
    await ensureBrowser(signal);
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
    // A script can close its page and leave a different tab active.
    const session = await ensureBrowser(signal);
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
    return { ...(await pageInfo(session)), entries: [...session.logs] };
  },

  close: closeBrowser,
};
