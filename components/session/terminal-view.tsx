'use client';

import '@xterm/xterm/css/xterm.css';

import { Geist_Mono } from 'next/font/google';
import { useTheme } from 'next-themes';
import { useEffect, useRef, useState } from 'react';
import { ArrowDownIcon, SquareTerminalIcon } from '@/components/common/contour';
import type { FitAddon } from '@xterm/addon-fit';
import type { Terminal as XTerm } from '@xterm/xterm';

import { TooltipButton } from '@/components/common/tooltip-button';
import { Loading, Placeholder } from '@/components/common/states';
import { Button } from '@/components/ui/button';
import { listTerminals } from '@/hooks/use-sessions';
import { usesDaytona } from '@/lib/sessions/machine-runtime';
import { fetchJson, sendJson } from '@/lib/queries';
import { errorMessage } from '@/lib/utils';

const mono = Geist_Mono({
  subsets: ['latin'],
  preload: false,
  adjustFontFallback: false,
  fallback: ['monospace'],
});
const fontSize = 13;

function terminalTheme(element: HTMLElement) {
  const style = getComputedStyle(element);
  const color = (token: string) => style.getPropertyValue(token).trim();
  const dark = !!element.closest('.dark');
  const background = color('--background');
  const foreground = color('--foreground');
  return {
    background,
    foreground,
    cursor: color('--primary'),
    cursorAccent: background,
    selectionBackground: dark ? '#394566' : '#d5e0ff',
    black: dark ? '#55565e' : foreground,
    brightBlack: color('--muted-foreground'),
    red: color('--destructive'),
    brightRed: color('--destructive'),
    green: dark ? '#81d9ac' : '#087249',
    brightGreen: dark ? '#91e7b9' : '#087249',
    yellow: dark ? '#edbd7a' : '#a4540c',
    brightYellow: dark ? '#f5cb82' : '#a4540c',
    blue: color('--chart-1'),
    brightBlue: color('--primary'),
    magenta: color('--chart-4'),
    brightMagenta: color('--chart-4'),
    cyan: dark ? '#7fcddd' : '#006b88',
    brightCyan: dark ? '#95dbe8' : '#006b88',
    white: foreground,
    brightWhite: foreground,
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
  { cols, rows }: XTerm,
) {
  if (id) {
    const { terminals } = await listTerminals(projectId);
    if (terminals.some(entry => entry.id === id)) {
      return id;
    }
  }
  const created = await sendJson<{ id: string }>(
    `/api/projects/${projectId}/terminals`,
    'POST',
    { cols, rows },
    'Could not open a terminal',
  );
  return created.id;
}

export function TerminalView({
  projectId,
  terminalId,
  onTerminalId,
  active,
}: {
  projectId: string;
  terminalId?: string;
  onTerminalId: (id: string) => void;
  active: boolean;
}) {
  const container = useRef<HTMLDivElement>(null);
  const view = useRef<{
    term: XTerm;
    fit: FitAddon;
    cursor: string;
  } | null>(null);
  const [endpoint, setEndpoint] = useState<string>();
  const { resolvedTheme } = useTheme();
  const [state, setState] = useState<
    'connecting' | 'ready' | 'exited' | 'error'
  >('connecting');
  const [error, setError] = useState<string | null>(null);
  const [scrolledUp, setScrolledUp] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const idRef = useRef(terminalId);
  // Initialize saved terminals on first visit and keep their local scrollback across tab switches.
  const [started, setStarted] = useState(active);
  if (active && !started) {
    setStarted(true);
  }

  useEffect(() => {
    if (!started) {
      return;
    }
    let disposed = false;

    (async () => {
      const [{ Terminal }, { FitAddon }] = await Promise.all([
        import('@xterm/xterm'),
        import('@xterm/addon-fit'),
        document.fonts.load(`${fontSize}px ${mono.style.fontFamily}`),
      ]);
      if (disposed || !container.current) {
        return;
      }
      const term = new Terminal({
        fontFamily: mono.style.fontFamily,
        fontSize,
        fontWeight: 450,
        fontWeightBold: 600,
        lineHeight: 1.25,
        cursorStyle: 'bar',
        cursorWidth: 2,
        scrollOnUserInput: true,
        scrollSensitivity: 0.7,
        cursorBlink: true,
        scrollback: 10_000,
        theme: terminalTheme(container.current),
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(container.current);
      fit.fit();
      view.current = { term, fit, cursor: '' };

      term.onScroll(() => {
        const { viewportY, baseY } = term.buffer.active;
        setScrolledUp(viewportY < baseY);
      });

      const base = `/api/projects/${projectId}/terminals`;
      const id = await openTerminal(projectId, idRef.current, term);
      if (disposed) {
        return;
      }
      idRef.current = id;
      onTerminalId(id);
      setEndpoint(`${base}/${id}`);
    })().catch((cause: unknown) => {
      if (!disposed) {
        setError(errorMessage(cause, 'Could not open a terminal'));
        setState('error');
      }
    });

    return () => {
      disposed = true;
      view.current?.term.dispose();
      view.current = null;
    };
    // The shell is created once per mount; a retry remounts through `attempt`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, started, attempt]);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (view.current && container.current) {
        view.current.term.options.theme = terminalTheme(container.current);
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [resolvedTheme]);

  // A hidden terminal keeps running in the workspace without occupying a browser connection.
  const ended = state === 'error' || state === 'exited';
  useEffect(() => {
    const current = view.current;
    if (!active || !current || !endpoint || !container.current || ended) {
      return;
    }
    const { term, fit, cursor } = current;
    let input: Promise<unknown> = Promise.resolve();
    const post = (body: unknown) => {
      input = input
        .then(() =>
          fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }),
        )
        .catch(() => undefined);
    };
    fit.fit();
    term.focus();
    const resize = term.onResize(({ cols, rows }) =>
      post({ resize: { cols, rows } }),
    );
    const connected = () => {
      setState('ready');
      post({ resize: { cols: term.cols, rows: term.rows } });
    };
    const exit = () => {
      term.write('\r\n\x1b[2m[process exited]\x1b[0m\r\n');
      setState('exited');
    };
    const failed = () => {
      setError('The terminal connection closed.');
      setState('error');
    };
    let disconnect: () => void;
    if (usesDaytona) {
      const abort = new AbortController();
      let socket: WebSocket | undefined;
      void fetchJson<{ url: string }>(
        endpoint,
        'Could not connect to the terminal',
        abort.signal,
      )
        .then(({ url }) => {
          if (abort.signal.aborted) {
            return;
          }
          const ws = new WebSocket(url);
          socket = ws;
          ws.binaryType = 'arraybuffer';
          ws.onopen = () => {
            // Daytona replays the PTY's retained output before switching to live frames.
            term.reset();
            connected();
          };
          ws.onmessage = event => term.write(new Uint8Array(event.data));
          ws.onclose = event => {
            if (!abort.signal.aborted) {
              if (event.wasClean) {
                exit();
              } else {
                failed();
              }
            }
          };
        })
        .catch(() => {
          if (!abort.signal.aborted) {
            failed();
          }
        });
      const listener = term.onData(data => {
        if (socket?.readyState === WebSocket.OPEN) {
          socket.send(data);
        }
      });
      disconnect = () => {
        abort.abort();
        socket?.close();
        listener.dispose();
      };
    } else {
      const events = new EventSource(
        cursor ? `${endpoint}?after=${cursor}` : endpoint,
      );
      events.onmessage = event => {
        term.write(decode(event.data));
        current.cursor = event.lastEventId;
      };
      events.addEventListener('exit', exit);
      events.onerror = () => {
        if (events.readyState === EventSource.CLOSED) {
          failed();
        }
      };
      events.onopen = connected;
      const listener = term.onData(data => post({ input: data }));
      disconnect = () => {
        events.close();
        listener.dispose();
      };
    }
    let resizeTimer: ReturnType<typeof setTimeout>;
    const observer = new ResizeObserver(() => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => fit.fit(), 120);
    });
    observer.observe(container.current);
    return () => {
      disconnect();
      resize.dispose();
      clearTimeout(resizeTimer);
      observer.disconnect();
    };
  }, [active, endpoint, ended]);

  if (state === 'error') {
    return (
      <Placeholder
        icon={SquareTerminalIcon}
        title="Terminal unavailable"
        description={error ?? 'Could not open a terminal'}
      >
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setEndpoint(undefined);
            setState('connecting');
            setAttempt(value => value + 1);
          }}
        >
          Try again
        </Button>
      </Placeholder>
    );
  }

  return (
    <div className="relative h-full min-w-0 overflow-hidden bg-background px-4 py-3 tracking-normal">
      {state === 'connecting' && (
        <Loading
          description="Starting the machine and opening a shell…"
          className="absolute inset-0 z-10 bg-background/80"
        />
      )}
      <div
        ref={container}
        className="size-full [font-variant-ligatures:none] [&_.xterm-viewport]:overscroll-contain [&_.xterm-viewport]:[scrollbar-width:thin]"
      />
      {scrolledUp && (
        <TooltipButton
          label="Jump to latest output"
          variant="outline"
          className="absolute right-6 bottom-4 z-10 rounded-full bg-background shadow-sm"
          onClick={() => {
            view.current?.term.scrollToBottom();
            view.current?.term.focus();
          }}
        >
          <ArrowDownIcon />
        </TooltipButton>
      )}
    </div>
  );
}
