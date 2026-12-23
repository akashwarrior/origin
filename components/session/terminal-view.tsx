"use client";

import "@xterm/xterm/css/xterm.css";

import { useTheme } from "next-themes";
import { useEffect, useRef, useState } from "react";
import { SquareTerminalIcon } from "@/components/common/contour";
import type { Terminal as XTerm } from "@xterm/xterm";

import { Loading, Placeholder } from "@/components/common/states";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/utils";

/** Resolves a CSS color token (any syntax the browser knows, e.g. oklch) to rgb() for canvas and WebGL consumers. */
function resolveColorToken(token: string, element: Element = document.documentElement) {
  const value = getComputedStyle(element).getPropertyValue(token).trim();
  if (!value) return null;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.fillStyle = value;
  context.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
  return a === 255 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(3)})`;
}

function terminalTheme() {
  const color = (token: string, fallback: string) => resolveColorToken(token) ?? fallback;
  return {
    background: color("--background", "#111"),
    foreground: color("--foreground", "#eee"),
    cursor: color("--foreground", "#eee"),
    cursorAccent: color("--background", "#111"),
    selectionBackground: color("--selection", "#335"),
  };
}

function decode(base64: string) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/**
 * An interactive shell on the session's machine. The shell lives on the server, so closing this view
 * (or reloading) keeps it running; reopening replays its scrollback.
 */
export function TerminalView({
  projectId,
  terminalId,
  follow,
  onTerminalId,
  active,
}: {
  projectId: string;
  terminalId?: string;
  /** Follow this background process's log instead of opening a shell. */
  follow?: string;
  onTerminalId: (id: string) => void;
  active: boolean;
}) {
  const container = useRef<HTMLDivElement>(null);
  const terminal = useRef<XTerm | null>(null);
  const fitRef = useRef<{ fit: () => void } | null>(null);
  const postResizeRef = useRef<(() => void) | null>(null);
  const { resolvedTheme } = useTheme();
  const [state, setState] = useState<"connecting" | "ready" | "exited" | "error">("connecting");
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const idRef = useRef(terminalId);

  useEffect(() => {
    let disposed = false;
    let events: EventSource | null = null;
    let observer: ResizeObserver | null = null;
    let resizeTimer: ReturnType<typeof setTimeout> | undefined;
    let input: Promise<unknown> = Promise.resolve();

    (async () => {
      const [{ Terminal }, { FitAddon }] = await Promise.all([
        import("@xterm/xterm"),
        import("@xterm/addon-fit"),
      ]);
      if (disposed || !container.current) return;
      const term = new Terminal({
        fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
        fontSize: 13,
        lineHeight: 1.25,
        cursorBlink: true,
        scrollback: 5_000,
        theme: terminalTheme(),
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(container.current);
      fit.fit();
      terminal.current = term;
      fitRef.current = fit;

      const base = `/api/projects/${projectId}/terminals`;
      let id = idRef.current;
      if (id) {
        const listed = await fetch(base)
          .then((response) => response.json() as Promise<{ terminals: Array<{ id: string }> }>)
          .catch(() => null);
        if (!listed?.terminals.some((entry) => entry.id === id)) id = undefined;
      }
      if (!id) {
        const response = await fetch(base, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cols: term.cols, rows: term.rows, ...(follow && { follow }) }),
        });
        if (!response.ok) {
          const body = (await response.json().catch(() => null)) as { error?: string } | null;
          throw new Error(body?.error ?? "Could not open a terminal");
        }
        id = ((await response.json()) as { id: string }).id;
        idRef.current = id;
        onTerminalId(id);
      }
      if (disposed) return;

      const post = (body: unknown) => {
        input = input
          .then(() =>
            fetch(`${base}/${id}`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
            }),
          )
          .catch(() => undefined);
      };
      const syncSize = () => {
        if (!container.current?.offsetWidth) return;
        fit.fit();
        post({ resize: { cols: term.cols, rows: term.rows } });
      };
      postResizeRef.current = syncSize;
      term.onData((data) => post({ input: data }));
      post({ resize: { cols: term.cols, rows: term.rows } });

      events = new EventSource(`${base}/${id}`);
      events.onopen = () => setState("ready");
      events.onmessage = (event) => term.write(decode(event.data));
      events.onerror = () => {
        if (disposed || events?.readyState !== EventSource.CLOSED) return;
        events.close();
        setError("The terminal connection closed.");
        setState("error");
      };
      events.addEventListener("exit", () => {
        term.write("\r\n\x1b[2m[process exited]\x1b[0m\r\n");
        setState("exited");
        events?.close();
      });

      observer = new ResizeObserver(() => {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(syncSize, 120);
      });
      observer.observe(container.current);
    })().catch((cause: unknown) => {
      if (disposed) return;
      setError(errorMessage(cause, "Could not open a terminal"));
      setState("error");
    });

    return () => {
      disposed = true;
      postResizeRef.current = null;
      clearTimeout(resizeTimer);
      observer?.disconnect();
      events?.close();
      terminal.current?.dispose();
      terminal.current = null;
    };
    // The shell is created once per mount; a retry remounts through `attempt`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, attempt]);

  useEffect(() => {
    if (terminal.current) terminal.current.options.theme = terminalTheme();
  }, [resolvedTheme]);

  useEffect(() => {
    if (!active) return;
    const frame = requestAnimationFrame(() => {
      if (postResizeRef.current) postResizeRef.current();
      else fitRef.current?.fit();
      terminal.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [active]);

  if (state === "error") {
    return (
      <Placeholder
        icon={SquareTerminalIcon}
        title="Terminal unavailable"
        description={error ?? "Could not open a terminal"}
      >
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            idRef.current = undefined;
            setState("connecting");
            setAttempt((value) => value + 1);
          }}
        >
          Try again
        </Button>
      </Placeholder>
    );
  }

  return (
    <div className="relative h-full bg-background p-3">
      {state === "connecting" && (
        <Loading
          description="Starting the machine and opening a shell…"
          className="absolute inset-0 z-10 bg-background/80"
        />
      )}
      <div ref={container} className="size-full" />
    </div>
  );
}
