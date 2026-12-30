"use client";

import "@xterm/xterm/css/xterm.css";

import { useTheme } from "next-themes";
import { useEffect, useRef, useState } from "react";
import { SquareTerminalIcon } from "@/components/common/contour";
import type { Terminal as XTerm } from "@xterm/xterm";

import { cssColorBytes } from "@/components/session/css-color";
import { Loading, Placeholder } from "@/components/common/states";
import { Button } from "@/components/ui/button";
import { listTerminals } from "@/hooks/use-sessions";
import { sendJson } from "@/lib/queries";
import { errorMessage } from "@/lib/utils";

/** Resolves a CSS color token (any syntax the browser knows, e.g. oklch) to rgb() for canvas and WebGL consumers. */
function resolveColorToken(token: string, element: Element = document.documentElement) {
  const value = getComputedStyle(element).getPropertyValue(token).trim();
  const bytes = value && cssColorBytes(value);
  if (!bytes) {
    return null;
  }
  const [r, g, b, a] = bytes;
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
  for (let index = 0; index < binary.length; index++) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

async function openTerminal(
  projectId: string,
  id: string | undefined,
  follow: string | undefined,
  { cols, rows }: XTerm,
) {
  if (id || follow) {
    const { terminals } = await listTerminals(projectId);
    const existing = terminals.find((entry) =>
      follow ? entry.follow === follow : entry.id === id && !entry.follow,
    );
    if (existing) {
      return existing.id;
    }
  }
  const created = await sendJson<{ id: string }>(
    `/api/projects/${projectId}/terminals`,
    "POST",
    { cols, rows, follow },
    "Could not open a terminal",
  );
  return created.id;
}

// Hiding or reloading preserves a shell. Closing its tab terminates it.
export function TerminalView({
  projectId,
  terminalId,
  follow,
  onOpening,
  onTerminalId,
  active,
}: {
  projectId: string;
  terminalId?: string;
  /** Follow this background process's log instead of opening a shell. */
  follow?: string;
  onOpening: (opening: Promise<string>) => void;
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
  // keepMounted retains an opened shell when switching tabs. A saved tab waits for its first visit.
  const [started, setStarted] = useState(active);
  if (active && !started) {
    setStarted(true);
  }

  useEffect(() => {
    if (!started) {
      return;
    }
    let disposed = false;
    let disconnect: (() => void) | undefined;
    let input: Promise<unknown> = Promise.resolve();

    (async () => {
      const [{ Terminal }, { FitAddon }] = await Promise.all([
        import("@xterm/xterm"),
        import("@xterm/addon-fit"),
      ]);
      if (disposed || !container.current) {
        return;
      }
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
      const opening = openTerminal(projectId, idRef.current, follow, term);
      onOpening(opening);
      const id = await opening;
      if (disposed) {
        return;
      }
      idRef.current = id;
      onTerminalId(id);

      const events = new EventSource(`${base}/${id}`);
      const post = (body: unknown) => {
        input = input
          .then(() => {
            if (disposed || events.readyState === EventSource.CLOSED) {
              return;
            }
            return fetch(`${base}/${id}`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
            });
          })
          .catch(() => undefined);
      };
      const syncSize = () => {
        if (!container.current?.offsetWidth) {
          return;
        }
        fit.fit();
        post({ resize: { cols: term.cols, rows: term.rows } });
      };
      postResizeRef.current = syncSize;
      const listener = term.onData((data) => post({ input: data }));
      post({ resize: { cols: term.cols, rows: term.rows } });

      let resizeTimer: ReturnType<typeof setTimeout> | undefined;
      const observer = new ResizeObserver(() => {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(syncSize, 120);
      });
      observer.observe(container.current);
      disconnect = () => {
        events.close();
        listener.dispose();
        clearTimeout(resizeTimer);
        observer.disconnect();
        postResizeRef.current = null;
      };
      events.onopen = () => setState("ready");
      events.onmessage = (event) => term.write(decode(event.data));
      events.onerror = () => {
        if (disposed || events.readyState !== EventSource.CLOSED) {
          return;
        }
        disconnect?.();
        setError("The terminal connection closed.");
        setState("error");
      };
      events.addEventListener("exit", () => {
        term.write("\r\n\x1b[2m[process exited]\x1b[0m\r\n");
        setState("exited");
        disconnect?.();
      });
    })().catch((cause: unknown) => {
      if (disposed) {
        return;
      }
      setError(errorMessage(cause, "Could not open a terminal"));
      setState("error");
    });

    return () => {
      disposed = true;
      disconnect?.();
      fitRef.current = null;
      terminal.current?.dispose();
      terminal.current = null;
    };
    // The shell is created once per mount; a retry remounts through `attempt`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, started, attempt]);

  useEffect(() => {
    if (terminal.current) {
      terminal.current.options.theme = terminalTheme();
    }
  }, [resolvedTheme]);

  useEffect(() => {
    if (!active) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      if (postResizeRef.current) {
        postResizeRef.current();
      } else {
        fitRef.current?.fit();
      }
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
