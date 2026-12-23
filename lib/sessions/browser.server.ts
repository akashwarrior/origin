import "server-only";

import { chromium, type Browser, type CDPSession, type Page } from "playwright-core";

import type { BrowserHost, BrowserLogEntry, BrowserPageState, BrowserScreenshot } from "@/ai/environment";
import { saveProjectAsset } from "@/lib/projects/uploads.server";
import {
  BROWSER_CDP_PORT,
  browserCdpHostPort,
  ensureMachine,
  getPreviewUrl,
  inspectMachine,
  listActivePorts,
  onMachineStop,
  touchMachine,
} from "./machine.server";
import type { ElementRect, InspectedElement } from "./session-types";

/**
 * Headless Chromium controller for a session's Docker machine.
 *
 * Chromium starts lazily inside the container on first use (either by the agent's `browser`
 * tool or when the user opens the Browser tab) and is driven from the host over loopback CDP via
 * `playwright-core`. Live screencast frames stream only while at least one Browser tab is watching.
 */

export const BROWSER_VIEWPORT = { width: 1280, height: 800 } as const;
const INTERNAL_CDP_PORT = 9223;
const MAX_LOGS = 80;
const SNAPSHOT_LIMIT = 12_000;
/** What a Playwright script's return value or failure may put in the agent's context. */
const RUN_RESULT_LIMIT = 16_000;
const RUN_ERROR_LIMIT = 4_000;
const RUN_TIMEOUT_MS = 30_000;

export type BrowserStreamEvent =
  | { type: "status"; running: boolean; url: string; title: string; width: number; height: number }
  | { type: "frame"; data: string; width: number; height: number }
  | { type: "closed" };

type SessionBrowser = {
  projectId: string;
  browser: Browser;
  page: Page;
  cdp: CDPSession;
  viewport: { width: number; height: number };
  logs: BrowserLogEntry[];
  listeners: Set<(event: BrowserStreamEvent) => void>;
  screencasting: boolean;
  lastFrame: { data: string; width: number; height: number } | null;
  url: string;
  title: string;
  closed: boolean;
};

const local = globalThis as typeof globalThis & {
  sessionBrowsers?: Map<string, SessionBrowser>;
  sessionBrowserBoots?: Map<string, Promise<SessionBrowser>>;
  browserStopHooked?: boolean;
};

const browsers = (local.sessionBrowsers ??= new Map());
const pendingBoots = (local.sessionBrowserBoots ??= new Map());

if (!local.browserStopHooked) {
  local.browserStopHooked = true;
  onMachineStop((projectId) => {
    void closeProjectBrowser(projectId, { stopProcess: false });
  });
}

function normalizeUrl(raw: string) {
  const trimmed = raw.trim();
  if (!trimmed) return "about:blank";
  if (/^(?:https?|about):/i.test(trimmed)) return trimmed;
  if (/^(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?::\d+)?(?:\/|$)/i.test(trimmed)) {
    return `http://${trimmed}`;
  }
  return `https://${trimmed}`;
}

async function cdpReady(hostPort: number) {
  try {
    const res = await fetch(`http://127.0.0.1:${hostPort}/json/version`, {
      signal: AbortSignal.timeout(1_200),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** Starts headless Chromium + a loopback socat forwarder inside the container if not running yet. */
async function startContainerChromium(projectId: string, hostPort: number, signal?: AbortSignal) {
  if (await cdpReady(hostPort)) return;
  const launchScript = `
    set -e
    mkdir -p /tmp/agent/chrome-profile
    CHROME=$(find /opt/pw-browsers -type f \\( -name chrome -o -name headless_shell \\) -executable 2>/dev/null | sort | head -n 1)
    if [ -z "$CHROME" ]; then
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
    SOCAT_PID=$(cat /tmp/agent/chrome-socat.pid 2>/dev/null || true)
    if [ -z "$SOCAT_PID" ] || ! kill -0 "$SOCAT_PID" 2>/dev/null; then
      setsid socat TCP-LISTEN:${BROWSER_CDP_PORT},bind=0.0.0.0,fork,reuseaddr TCP:127.0.0.1:${INTERNAL_CDP_PORT} >/tmp/agent/chrome-socat.log 2>&1 </dev/null &
      echo $! > /tmp/agent/chrome-socat.pid
    fi
  `;
  const started = await inspectMachine(projectId, launchScript, { timeoutMs: 20_000, signal });
  if (started.exitCode !== 0) {
    throw new Error(started.stderr.trim() || "Failed to start Chromium inside the session machine.");
  }
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    if (await cdpReady(hostPort)) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("Timed out waiting for Chromium to start inside the session machine.");
}

function pushLog(session: SessionBrowser, entry: BrowserLogEntry) {
  session.logs.push(entry);
  if (session.logs.length > MAX_LOGS) {
    session.logs.splice(0, session.logs.length - MAX_LOGS);
  }
}

function emitStatus(session: SessionBrowser) {
  const event: BrowserStreamEvent = {
    type: "status",
    running: !session.closed,
    url: session.url,
    title: session.title,
    width: session.viewport.width,
    height: session.viewport.height,
  };
  for (const listener of session.listeners) listener(event);
}

async function emitImmediateFrame(session: SessionBrowser) {
  if (session.closed || session.listeners.size === 0) return;
  try {
    const buffer = await session.page.screenshot({ type: "jpeg", quality: 82 });
    if (session.closed) return;
    const frame = {
      data: buffer.toString("base64"),
      width: session.viewport.width,
      height: session.viewport.height,
    };
    session.lastFrame = frame;
    const event: BrowserStreamEvent = { type: "frame", ...frame };
    for (const listener of session.listeners) listener(event);
  } catch {
    // Ignore transient screenshot errors during navigation.
  }
}

async function syncScreencast(session: SessionBrowser, restart = false) {
  if (session.closed) return;
  const want = session.listeners.size > 0;
  if (!restart && want === session.screencasting) return;
  try {
    if (session.screencasting) {
      await session.cdp.send("Page.stopScreencast").catch(() => undefined);
      session.screencasting = false;
    }
    if (want) {
      session.screencasting = true;
      await session.cdp.send("Page.startScreencast", {
        format: "jpeg",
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

function localPortOf(rawUrl: string): number | undefined {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1" && parsed.hostname !== "0.0.0.0") {
      return undefined;
    }
    const port = parsed.port ? Number(parsed.port) : parsed.protocol === "https:" ? 443 : 80;
    return Number.isInteger(port) && port > 0 ? port : undefined;
  } catch {
    return undefined;
  }
}

async function resolveExternalPreviewUrl(
  projectId: string,
  rawUrl: string,
): Promise<{ port?: number; previewUrl?: string }> {
  const port = localPortOf(rawUrl);
  if (!port) return {};
  try {
    const base = getPreviewUrl(projectId, port);
    if (!base) return { port };
    const parsed = new URL(rawUrl);
    const suffix = `${parsed.pathname === "/" && !parsed.search && !parsed.hash ? "" : parsed.pathname}${parsed.search}${parsed.hash}`;
    return { port, previewUrl: `${base}${suffix}` };
  } catch {
    return { port };
  }
}

async function maybeOpenActivePort(session: SessionBrowser, signal?: AbortSignal) {
  if (session.closed || (session.url && session.url !== "about:blank")) return;
  const ports = await listActivePorts(session.projectId, signal).catch(() => []);
  const active = ports[0];
  if (!active) return;
  await session.page
    .goto(active.url, { waitUntil: "domcontentloaded", timeout: 15_000 })
    .catch(() => undefined);
  session.url = session.page.url();
  session.title = await session.page.title().catch(() => "");
  emitStatus(session);
  void emitImmediateFrame(session);
}

async function connectSessionBrowser(projectId: string, signal?: AbortSignal): Promise<SessionBrowser> {
  await ensureMachine(projectId, signal);
  const hostPort = await browserCdpHostPort(projectId);
  if (!hostPort) {
    throw new Error("This session machine predates browser support. Put it to sleep or start a new session.");
  }
  await startContainerChromium(projectId, hostPort, signal);
  signal?.throwIfAborted();

  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${hostPort}`, { timeout: 15_000 });
  const context = browser.contexts()[0] ?? (await browser.newContext({ viewport: BROWSER_VIEWPORT }));
  const page = context.pages()[0] ?? (await context.newPage());
  const viewport = { ...BROWSER_VIEWPORT };
  await page.setViewportSize(viewport);
  const cdp = await context.newCDPSession(page);

  const session: SessionBrowser = {
    projectId,
    browser,
    page,
    cdp,
    viewport,
    logs: [],
    listeners: new Set(),
    screencasting: false,
    lastFrame: null,
    url: page.url(),
    title: await page.title().catch(() => ""),
    closed: false,
  };

  page.on("console", (message) => {
    const type = message.type();
    const level: BrowserLogEntry["level"] =
      type === "error" ? "error" : type === "warning" ? "warn" : type === "info" ? "info" : "log";
    pushLog(session, { level, text: message.text().slice(0, 600), at: Date.now() });
  });
  page.on("pageerror", (error) => {
    pushLog(session, {
      level: "pageerror",
      text: String(error.message || error).slice(0, 600),
      at: Date.now(),
    });
  });
  page.on("requestfailed", (req) => {
    pushLog(session, {
      level: "network",
      text: `FAILED ${req.method()} ${req.url()} (${req.failure()?.errorText ?? "failed"})`,
      at: Date.now(),
    });
  });
  page.on("response", (res) => {
    if (res.status() >= 400) {
      pushLog(session, {
        level: "network",
        text: `${res.status()} ${res.request().method()} ${res.url()}`,
        at: Date.now(),
      });
    }
  });
  page.on("framenavigated", (frame) => {
    if (frame !== page.mainFrame()) return;
    session.url = page.url();
    void page
      .title()
      .then((title) => {
        session.title = title;
        emitStatus(session);
      })
      .catch(() => emitStatus(session));
  });

  cdp.on(
    "Page.screencastFrame",
    (payload: {
      data: string;
      sessionId: number;
      metadata: { deviceWidth: number; deviceHeight: number };
    }) => {
      void cdp.send("Page.screencastFrameAck", { sessionId: payload.sessionId }).catch(() => undefined);
      if (session.closed) return;
      const width = payload.metadata.deviceWidth || session.viewport.width;
      const height = payload.metadata.deviceHeight || session.viewport.height;
      session.lastFrame = { data: payload.data, width, height };
      const event: BrowserStreamEvent = { type: "frame", data: payload.data, width, height };
      for (const listener of session.listeners) listener(event);
    },
  );

  browser.on("disconnected", () => {
    if (session.closed) return;
    session.closed = true;
    browsers.delete(projectId);
    for (const listener of session.listeners) listener({ type: "closed" });
    session.listeners.clear();
  });

  browsers.set(projectId, session);
  return session;
}

/** Returns the running browser for `projectId`, lazily launching Chromium on demand. */
export async function ensureBrowser(projectId: string, signal?: AbortSignal): Promise<SessionBrowser> {
  touchMachine(projectId);
  const existing = browsers.get(projectId);
  if (existing && !existing.closed && existing.browser.isConnected()) return existing;
  if (existing) browsers.delete(projectId);

  let boot = pendingBoots.get(projectId);
  if (!boot) {
    boot = connectSessionBrowser(projectId, signal).finally(() => pendingBoots.delete(projectId));
    pendingBoots.set(projectId, boot);
  }
  return boot;
}

export function getBrowser(projectId: string) {
  const existing = browsers.get(projectId);
  return existing && !existing.closed && existing.browser.isConnected() ? existing : null;
}

/** Disconnects Playwright and optionally shuts down Chromium inside the container to free RAM. */
export async function closeProjectBrowser(
  projectId: string,
  { stopProcess = true }: { stopProcess?: boolean } = {},
) {
  const existing = browsers.get(projectId);
  browsers.delete(projectId);
  if (existing && !existing.closed) {
    existing.closed = true;
    for (const listener of existing.listeners) listener({ type: "closed" });
    existing.listeners.clear();
    if (stopProcess) {
      await existing.cdp.send("Browser.close").catch(() => undefined);
    }
    await existing.cdp.detach().catch(() => undefined);
    await existing.browser.close().catch(() => undefined);
  }
}

/** Subscribes a live Browser tab to screencast frames and URL/title updates. */
export function subscribeBrowser(session: SessionBrowser, listener: (event: BrowserStreamEvent) => void) {
  session.listeners.add(listener);
  listener({
    type: "status",
    running: !session.closed,
    url: session.url,
    title: session.title,
    width: session.viewport.width,
    height: session.viewport.height,
  });
  if (session.lastFrame) {
    listener({ type: "frame", ...session.lastFrame });
  } else {
    void emitImmediateFrame(session);
  }
  void syncScreencast(session);
  if (!session.url || session.url === "about:blank") {
    void maybeOpenActivePort(session);
  }
  return () => {
    session.listeners.delete(listener);
    void syncScreencast(session);
  };
}

/** Persists a browser screenshot in session object storage so users can see it directly in chat. */
async function saveScreenshotAsset(projectId: string, bytes: Uint8Array) {
  try {
    const saved = await saveProjectAsset(projectId, {
      filename: `screenshot-${Date.now()}.jpg`,
      mediaType: "image/jpeg",
      bytes,
    });
    return saved;
  } catch {
    return undefined;
  }
}

async function readPageState(session: SessionBrowser): Promise<BrowserPageState> {
  const url = session.page.url();
  const title = await session.page.title().catch(() => "");
  session.url = url;
  session.title = title;
  emitStatus(session);

  let snapshot = "";
  try {
    snapshot = await session.page.locator("body").ariaSnapshot({ timeout: 5_000 });
  } catch {
    snapshot = await session.page.evaluate(() => document.body?.innerText ?? "").catch(() => "");
  }
  if (snapshot.length > SNAPSHOT_LIMIT) {
    snapshot = `${snapshot.slice(0, SNAPSHOT_LIMIT)}\n…[truncated]`;
  }
  const recentErrors = session.logs
    .filter((entry) => entry.level === "error" || entry.level === "pageerror" || entry.level === "network")
    .slice(-10)
    .map((entry) => `[${entry.level}] ${entry.text}`);
  return { url, title, snapshot: snapshot || "(empty page)", recentErrors };
}

/** Inspects the DOM element at viewport CSS coordinates `(x, y)` for the visual selector overlay. */
async function inspectElementAt(projectId: string, x: number, y: number): Promise<InspectedElement | null> {
  const session = await ensureBrowser(projectId);
  return session.page.evaluate(
    ({ px, py }) => {
      const el = document.elementFromPoint(px, py);
      if (!(el instanceof Element) || el === document.documentElement) return null;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;

      const cssPath = (node: Element): string => {
        if (node.id && /^[A-Za-z_][\w-]*$/.test(node.id)) return `#${CSS.escape(node.id)}`;
        const parts: string[] = [];
        let cur: Element | null = node;
        while (cur && cur.nodeType === 1 && cur !== document.body && parts.length < 5) {
          let part = cur.tagName.toLowerCase();
          if (cur.id && /^[A-Za-z_][\w-]*$/.test(cur.id)) {
            parts.unshift(`#${CSS.escape(cur.id)}`);
            break;
          }
          const parent: Element | null = cur.parentElement;
          if (parent) {
            const tagName = cur.tagName;
            const sameTag = Array.from(parent.children).filter((child) => child.tagName === tagName);
            if (sameTag.length > 1) {
              part += `:nth-of-type(${sameTag.indexOf(cur) + 1})`;
            }
          }
          parts.unshift(part);
          cur = parent;
        }
        return parts.join(" > ");
      };

      const cs = window.getComputedStyle(el);
      const tag = el.tagName.toLowerCase();
      const isMedia =
        tag === "img" || tag === "svg" || tag === "video" || tag === "canvas" || tag === "picture";

      let componentHint: string | undefined;
      for (const key of Object.keys(el)) {
        if (key.startsWith("__reactFiber$") || key.startsWith("__reactInternalInstance$")) {
          type Fiber = {
            type?: unknown;
            _debugOwner?: Fiber;
            return?: Fiber;
            _debugSource?: { fileName?: string; lineNumber?: number };
          };
          let fiber = (el as unknown as Record<string, Fiber | undefined>)[key];
          for (let depth = 0; fiber && depth < 12; depth++) {
            const fn = fiber.type as { displayName?: string; name?: string } | undefined;
            const name = typeof fiber.type === "function" ? fn?.displayName || fn?.name : undefined;
            if (name && /^[A-Z]/.test(name)) {
              const src = fiber._debugSource?.fileName
                ? ` (${fiber._debugSource.fileName}:${fiber._debugSource.lineNumber ?? 1})`
                : "";
              componentHint = `${name}${src}`;
              break;
            }
            fiber = fiber._debugOwner ?? fiber.return;
          }
          break;
        }
      }

      const text = (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 140);
      return {
        rect: {
          x: Math.round(rect.left),
          y: Math.round(rect.top),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        },
        tagName: tag,
        id: el.id || "",
        className: typeof el.className === "string" ? el.className.slice(0, 180) : "",
        selector: cssPath(el),
        text,
        isMedia,
        componentHint,
        styles: {
          fontFamily: cs.fontFamily.split(",")[0]?.replace(/["']/g, "").trim() || "sans-serif",
          fontSize: cs.fontSize,
          color: cs.color,
          opacity: `${Math.round(Number.parseFloat(cs.opacity || "1") * 100)}%`,
          backgroundColor: cs.backgroundColor,
          objectFit: cs.objectFit || "fill",
          width: `${Math.round(rect.width)}px`,
          height: `${Math.round(rect.height)}px`,
          minWidth: cs.minWidth === "0px" ? "auto" : cs.minWidth,
        },
      };
    },
    { px: x, py: y },
  );
}

/** Applies live CSS style overrides to a selected element so users preview tweaks immediately. */
async function previewElementStyles(
  projectId: string,
  selector: string,
  styles: Record<string, string>,
): Promise<ElementRect | null> {
  const session = await ensureBrowser(projectId);
  const rect = await session.page.evaluate(
    ({ sel, next }) => {
      const el = document.querySelector(sel);
      if (!(el instanceof HTMLElement || el instanceof SVGElement)) return null;
      const htmlEl = el as HTMLElement;
      const saved: Record<string, string> = htmlEl.dataset.__originOrigStyle
        ? JSON.parse(htmlEl.dataset.__originOrigStyle)
        : {};
      for (const [prop, val] of Object.entries(next)) {
        if (!(prop in saved)) {
          saved[prop] = htmlEl.style.getPropertyValue(prop);
        }
        if (val) htmlEl.style.setProperty(prop, val);
        else htmlEl.style.removeProperty(prop);
      }
      htmlEl.dataset.__originOrigStyle = JSON.stringify(saved);
      const r = htmlEl.getBoundingClientRect();
      return {
        x: Math.round(r.left),
        y: Math.round(r.top),
        width: Math.round(r.width),
        height: Math.round(r.height),
      };
    },
    { sel: selector, next: styles },
  );
  void emitImmediateFrame(session);
  return rect;
}

/** Restores any live inline CSS overrides previously applied via `previewElementStyles`. */
async function resetElementStyles(projectId: string, selector: string): Promise<ElementRect | null> {
  const session = await ensureBrowser(projectId);
  const rect = await session.page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!(el instanceof HTMLElement || el instanceof SVGElement)) return null;
    const htmlEl = el as HTMLElement;
    if (htmlEl.dataset.__originOrigStyle) {
      const saved = JSON.parse(htmlEl.dataset.__originOrigStyle) as Record<string, string>;
      for (const [prop, val] of Object.entries(saved)) {
        if (val) htmlEl.style.setProperty(prop, val);
        else htmlEl.style.removeProperty(prop);
      }
      delete htmlEl.dataset.__originOrigStyle;
    }
    const r = htmlEl.getBoundingClientRect();
    return {
      x: Math.round(r.left),
      y: Math.round(r.top),
      width: Math.round(r.width),
      height: Math.round(r.height),
    };
  }, selector);
  void emitImmediateFrame(session);
  return rect;
}

/** Handles direct user interactions from the live Browser tab (address bar, resize, mouse, scroll, keyboard, inspector). */
export async function handleUserBrowserAction(
  projectId: string,
  action:
    | { type: "navigate"; url: string }
    | { type: "back" | "forward" | "reload" }
    | { type: "resize"; width: number; height: number }
    | { type: "click"; x: number; y: number; button?: "left" | "right" | "middle"; clickCount?: number }
    | { type: "wheel"; x: number; y: number; deltaX: number; deltaY: number }
    | { type: "key"; key: string }
    | { type: "text"; text: string }
    | { type: "inspect"; x: number; y: number }
    | { type: "style"; selector: string; styles: Record<string, string> }
    | { type: "reset-style"; selector: string },
): Promise<unknown> {
  if (action.type === "inspect") return { element: await inspectElementAt(projectId, action.x, action.y) };
  if (action.type === "style")
    return { rect: await previewElementStyles(projectId, action.selector, action.styles) };
  if (action.type === "reset-style") return { rect: await resetElementStyles(projectId, action.selector) };

  const session = await ensureBrowser(projectId);
  touchMachine(projectId);
  const { page } = session;
  switch (action.type) {
    case "navigate":
      await page.goto(normalizeUrl(action.url), { waitUntil: "domcontentloaded", timeout: 20_000 });
      break;
    case "back":
      await page.goBack({ waitUntil: "domcontentloaded", timeout: 10_000 }).catch(() => undefined);
      break;
    case "forward":
      await page.goForward({ waitUntil: "domcontentloaded", timeout: 10_000 }).catch(() => undefined);
      break;
    case "reload":
      await page.reload({ waitUntil: "domcontentloaded", timeout: 15_000 });
      break;
    case "resize": {
      const width = Math.max(360, Math.min(1920, Math.round(action.width)));
      const height = Math.max(320, Math.min(1200, Math.round(action.height)));
      if (width !== session.viewport.width || height !== session.viewport.height) {
        session.viewport = { width, height };
        await page.setViewportSize(session.viewport);
        await syncScreencast(session, true);
        void emitImmediateFrame(session);
      }
      break;
    }
    case "click":
      await page.mouse.click(action.x, action.y, {
        button: action.button ?? "left",
        clickCount: action.clickCount ?? 1,
      });
      break;
    case "wheel":
      await page.mouse.move(action.x, action.y);
      await page.mouse.wheel(action.deltaX, action.deltaY);
      break;
    case "key":
      await page.keyboard.press(action.key);
      break;
    case "text":
      await page.keyboard.insertText(action.text);
      break;
  }
  session.url = page.url();
  session.title = await page.title().catch(() => "");
  emitStatus(session);
  return null;
}

async function captureJpeg(session: SessionBrowser, fullPage: boolean): Promise<Buffer> {
  try {
    return await session.page.screenshot({
      type: "jpeg",
      quality: 82,
      fullPage,
      animations: "allow",
      timeout: 12_000,
    });
  } catch (error) {
    if (session.closed) throw error;
    // Playwright's screenshot waits for `document.fonts.ready` and animation stability; fall back
    // directly to CDP capture when slow external fonts or continuous WebGL RAF loops stall it.
    const { data } = await session.cdp.send("Page.captureScreenshot", {
      format: "jpeg",
      quality: 82,
      captureBeyondViewport: fullPage,
    });
    return Buffer.from(data, "base64");
  }
}

async function captureAgentScreenshot(
  session: SessionBrowser,
  projectId: string,
  { fullPage = false, preferDesktop = true }: { fullPage?: boolean; preferDesktop?: boolean } = {},
): Promise<BrowserScreenshot> {
  const prevViewport = session.page.viewportSize() ?? session.viewport;
  const resizedForShot = preferDesktop && prevViewport.width < BROWSER_VIEWPORT.width;
  if (resizedForShot) {
    await session.page.setViewportSize(BROWSER_VIEWPORT);
    await session.page
      .evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
      .catch(() => undefined);
  }
  try {
    const activeViewport = session.page.viewportSize() ?? BROWSER_VIEWPORT;
    const buffer = await captureJpeg(session, fullPage);
    const title = await session.page.title().catch(() => "");
    const url = session.page.url();
    session.url = url;
    session.title = title;
    const saved = await saveScreenshotAsset(projectId, buffer);
    return {
      url,
      title,
      mediaType: "image/jpeg",
      base64: buffer.toString("base64"),
      width: activeViewport.width,
      height: activeViewport.height,
      imageUrl: saved?.url,
      assetId: saved?.id,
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
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 25_000 });
  await page.waitForLoadState("load", { timeout: 6_000 }).catch(() => undefined);
  await page.waitForLoadState("networkidle", { timeout: 4_000 }).catch(() => undefined);
  if (settleMs > 0) {
    await page
      .evaluate(() =>
        Promise.race([
          document.fonts?.ready ?? Promise.resolve(),
          new Promise((resolve) => setTimeout(resolve, 2_000)),
        ]),
      )
      .catch(() => undefined);
    await page.waitForTimeout(settleMs);
    await page
      .evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      .catch(() => undefined);
  }
}

/** The `BrowserHost` adapter passed into `AgentEnvironment` for a session. */
export function sessionBrowserHost(projectId: string): BrowserHost {
  return {
    async open(url, signal) {
      const session = await ensureBrowser(projectId, signal);
      await navigateAndSettle(session.page, normalizeUrl(url));
      void emitImmediateFrame(session);
      const state = await readPageState(session);
      const { previewUrl } = await resolveExternalPreviewUrl(projectId, state.url);
      return { ...state, ...(previewUrl ? { previewUrl } : {}) };
    },

    async preview({ port, url, title }, signal) {
      const targetUrl = url?.trim()
        ? normalizeUrl(url)
        : port
          ? `http://localhost:${port}`
          : (await listActivePorts(projectId, signal))[0]?.url;
      if (!targetUrl) {
        throw new Error("No active web server found. Start a server or pass a port or url.");
      }
      const session = await ensureBrowser(projectId, signal);
      await navigateAndSettle(session.page, targetUrl);
      void emitImmediateFrame(session);
      const liveUrl = session.page.url();
      const pageTitle = title?.trim() || (await session.page.title().catch(() => "")) || liveUrl;
      session.url = liveUrl;
      session.title = pageTitle;
      emitStatus(session);
      const resolved = await resolveExternalPreviewUrl(projectId, liveUrl);
      return {
        url: liveUrl,
        title: pageTitle,
        ...(resolved.port ? { port: resolved.port } : {}),
        ...(resolved.previewUrl ? { previewUrl: resolved.previewUrl } : {}),
      };
    },

    async snapshot(signal) {
      const session = await ensureBrowser(projectId, signal);
      return readPageState(session);
    },

    async screenshot({ url, fullPage = false, signal } = {}): Promise<BrowserScreenshot> {
      const session = await ensureBrowser(projectId, signal);
      if (url?.trim()) {
        await navigateAndSettle(session.page, normalizeUrl(url), 800);
      }
      return captureAgentScreenshot(session, projectId, { fullPage, preferDesktop: true });
    },

    async run(script, { screenshot: capture = false, fullPage = false, signal } = {}) {
      const session = await ensureBrowser(projectId, signal);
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
    let serialized = null;
    try {
      serialized = value === undefined ? undefined : JSON.parse(JSON.stringify(value));
    } catch {
      serialized = String(value);
    }
    process.stdout.write("\\n" + SENTINEL + JSON.stringify({ value: serialized }) + "\\n");
  } finally {
    await browser.close().catch(() => {});
  }
})().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
`;
      const result = await inspectMachine(projectId, `node -e "$PW_RUNNER"`, {
        timeoutMs: RUN_TIMEOUT_MS,
        signal,
        env: { PW_RUNNER: runner, PW_SCRIPT: script, NODE_PATH: "/usr/local/lib/node_modules" },
      });
      if (result.exitCode !== 0) {
        const detail = (result.stderr || result.stdout).trim();
        // The end of a stack trace says where the script failed.
        throw new Error(detail ? detail.slice(-RUN_ERROR_LIMIT) : "Playwright script failed.");
      }
      const marker = "__ORIGIN_PW_RESULT__:";
      const idx = result.stdout.lastIndexOf(marker);
      let value: unknown;
      if (idx >= 0) {
        const line = result.stdout.slice(idx + marker.length).split("\n", 1)[0];
        try {
          value = (JSON.parse(line) as { value?: unknown }).value;
        } catch {
          // Ignore unparseable return value.
        }
      }
      // A script that returns the whole page would flood the agent's context.
      const json = value === undefined ? "" : (JSON.stringify(value) ?? "");
      if (json.length > RUN_RESULT_LIMIT) {
        value = `${json.slice(0, RUN_RESULT_LIMIT)}…[${json.length - RUN_RESULT_LIMIT} more characters; return less, or write it to a file and read parts of it]`;
      }
      const actualViewport = session.page.viewportSize();
      if (
        actualViewport &&
        (actualViewport.width !== session.viewport.width || actualViewport.height !== session.viewport.height)
      ) {
        session.viewport = actualViewport;
      }
      void emitImmediateFrame(session);
      const state = await readPageState(session);
      const screenshot = capture
        ? await captureAgentScreenshot(session, projectId, {
            fullPage,
            preferDesktop: !script.includes("setViewportSize"),
          })
        : undefined;
      return {
        ...state,
        ...(value !== undefined ? { value } : {}),
        ...(screenshot ? { screenshot } : {}),
      };
    },

    async console(signal) {
      const session = await ensureBrowser(projectId, signal);
      const title = await session.page.title().catch(() => "");
      return { url: session.page.url(), title, entries: [...session.logs] };
    },

    async ports(signal) {
      const ports = await listActivePorts(projectId, signal);
      const current = getBrowser(projectId);
      return {
        ports: ports.map(({ port, process, url, previewUrl }) => ({
          port,
          ...(process ? { process } : {}),
          url,
          previewUrl,
        })),
        currentUrl: current?.url ?? "",
        title: current?.title ?? "",
      };
    },

    async close() {
      await closeProjectBrowser(projectId);
    },
  };
}
