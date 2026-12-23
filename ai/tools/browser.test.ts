import { describe, expect, it, vi } from "vitest";

import type { BrowserHost } from "@/ai/environment";
import { browser } from "@/ai/tools/browser";

const signal = new AbortController().signal;
const options = { toolCallId: "t1", messages: [], abortSignal: signal };

function fakeBrowser(): BrowserHost {
  const page = {
    url: "http://localhost:3000",
    title: "App",
    snapshot: '- button "Submit"',
    recentErrors: [],
  };
  return {
    open: vi.fn(async (url) => ({ ...page, url })),
    preview: vi.fn(async ({ port, url, title }) => ({
      url: url ?? `http://localhost:${port ?? 3000}`,
      title: title ?? "App",
      port: port ?? 3000,
      previewUrl: "https://session-3001.preview.example",
    })),
    snapshot: vi.fn(async () => page),
    screenshot: vi.fn(async (opts) => ({
      url: opts?.url ?? page.url,
      title: page.title,
      mediaType: "image/jpeg" as const,
      base64: "/9j/4AAQ",
      width: 1280,
      height: 800,
      imageUrl: "/api/assets/shot-1",
    })),
    run: vi.fn(async (_script, opts) => ({
      ...page,
      value: { signedIn: true },
      ...(opts?.screenshot
        ? {
            screenshot: {
              url: page.url,
              title: page.title,
              mediaType: "image/jpeg" as const,
              base64: "/9j/4AAQ",
              width: 1280,
              height: 800,
              imageUrl: "/api/assets/shot-run",
            },
          }
        : {}),
    })),
    console: vi.fn(async () => ({ url: page.url, title: page.title, entries: [] })),
    ports: vi.fn(async () => ({
      ports: [
        {
          port: 3001,
          process: "next-server",
          url: "http://localhost:3001",
          previewUrl: "https://session-3001.preview.example",
        },
      ],
      currentUrl: page.url,
      title: page.title,
    })),
    close: vi.fn(async () => undefined),
  };
}

describe("browser tool", () => {
  it.each(["screenshot", "run"] as const)(
    "keeps %s images visible to the model when sharing fails",
    async (action) => {
      const host = fakeBrowser();
      const shot = { ...(await host.screenshot()), imageUrl: undefined };
      vi.mocked(host.screenshot).mockResolvedValue(shot);
      vi.mocked(host.run).mockResolvedValue({ ...(await host.snapshot()), value: "ready", screenshot: shot });
      const attach = vi.fn();
      const result = await browser(host, signal, attach).execute!(
        { action, script: "return 'ready'", screenshot: true },
        options,
      );
      expect(attach).toHaveBeenCalledWith(expect.objectContaining({ base64: shot.base64 }));
      expect(result).toMatchObject({ attached: true, error: { code: "IMAGE_SAVE_FAILED" } });
      expect(result).not.toHaveProperty("imageUrl");
      if (action === "run") expect(result).toHaveProperty("value", "ready");
    },
  );

  it("navigates and returns the accessibility snapshot", async () => {
    const host = fakeBrowser();
    const result = await browser(host, signal).execute!(
      { action: "open", url: "http://localhost:3000" },
      options,
    );
    expect(host.open).toHaveBeenCalledWith("http://localhost:3000", signal);
    expect(result).toMatchObject({ url: "http://localhost:3000", title: "App" });
  });

  it("attaches screenshots visually via attachImage, supports 1-step url, and returns imageUrl", async () => {
    const host = fakeBrowser();
    const attached: Array<{ path: string; mediaType: string; base64: string }> = [];
    const result = await browser(host, signal, (img) => attached.push(img)).execute!(
      { action: "screenshot", url: "http://localhost:3000/about" },
      options,
    );
    expect(host.screenshot).toHaveBeenCalledWith({
      url: "http://localhost:3000/about",
      fullPage: undefined,
      signal,
    });
    expect(attached).toEqual([
      { path: "browser:http://localhost:3000/about", mediaType: "image/jpeg", base64: "/9j/4AAQ" },
    ]);
    expect(result).toMatchObject({
      url: "http://localhost:3000/about",
      attached: true,
      width: 1280,
      height: 800,
      imageUrl: "/api/assets/shot-1",
    });
  });

  it("reports active ports and creates clickable previews on any port", async () => {
    const host = fakeBrowser();
    const ports = await browser(host, signal).execute!({ action: "ports" }, options);
    expect(ports).toMatchObject({
      currentUrl: "http://localhost:3000",
      ports: [
        {
          port: 3001,
          process: "next-server",
          url: "http://localhost:3001",
          previewUrl: "https://session-3001.preview.example",
        },
      ],
    });
    const preview = await browser(host, signal).execute!(
      { action: "preview", port: 3001, title: "Next.js app" },
      options,
    );
    expect(preview).toMatchObject({
      url: "http://localhost:3001",
      title: "Next.js app",
      port: 3001,
      previewUrl: "https://session-3001.preview.example",
    });
  });

  it("runs native Playwright scripts against the sandboxed browser and optionally captures a screenshot", async () => {
    const host = fakeBrowser();
    const attached: Array<{ path: string; mediaType: string; base64: string }> = [];
    const script = `await context.addCookies([{ name: "sid", value: "abc", url: "http://localhost:3000", httpOnly: true }]); return { signedIn: true };`;
    const result = await browser(host, signal, (img) => attached.push(img)).execute!(
      { action: "run", script, screenshot: true },
      options,
    );
    expect(host.run).toHaveBeenCalledWith(script, { screenshot: true, fullPage: undefined, signal });
    expect(attached).toEqual([
      { path: "browser:http://localhost:3000", mediaType: "image/jpeg", base64: "/9j/4AAQ" },
    ]);
    expect(result).toMatchObject({
      value: { signedIn: true },
      attached: true,
      imageUrl: "/api/assets/shot-run",
    });
  });

  it("returns an inline error instead of throwing when required params are missing", async () => {
    const host = fakeBrowser();
    expect(await browser(host, signal).execute!({ action: "open" }, options)).toEqual({
      error: "action='open' requires url.",
    });
    expect(await browser(host, signal).execute!({ action: "run" }, options)).toEqual({
      error: "action='run' requires script.",
    });
  });
});
