'use client';

import '@xterm/xterm/css/xterm.css';

import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import { useTheme } from 'next-themes';
import { Geist_Mono } from 'next/font/google';
import { useEffect, useEffectEvent, useRef, useState } from 'react';

import { ArrowDownIcon, SquareTerminalIcon } from '@/components/common/contour';
import { Loading, Placeholder } from '@/components/common/states';
import { TooltipButton } from '@/components/common/tooltip-button';
import { Button } from '@/components/ui/button';
import { listTerminals } from '@/hooks/use-sessions';
import { fetchJson, sendJson } from '@/lib/queries';
import { usesDaytona } from '@/lib/sessions/machine-runtime';
import { errorMessage } from '@/lib/utils';

const mono = Geist_Mono({
  subsets: ['latin'],
  preload: false,
  adjustFontFallback: false,
  fallback: ['monospace'],
});
const FONT_SIZE = 13;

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

async function openTerminal(
  projectId: string,
  id: string | undefined,
  { cols, rows }: Terminal,
  signal: AbortSignal,
) {
  if (id) {
    const { terminals } = await listTerminals(projectId, signal);
    if (terminals.some(entry => entry.id === id)) {
      return id;
    }
  }
  const created = await sendJson<{ id: string }>(
    `/api/projects/${projectId}/terminals`,
    'POST',
    { cols, rows },
    'Could not open a terminal',
    signal,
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
    term: Terminal;
    fit: FitAddon;
    cursor: string;
  } | null>(null);
  const [endpoint, setEndpoint] = useState<string>();
  const { resolvedTheme } = useTheme();
  const [state, setState] = useState<'connecting' | 'ready' | 'exited' | Error>(
    'connecting',
  );
  const [scrolledUp, setScrolledUp] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const getTerminalId = useEffectEvent(() => terminalId);
  const reportTerminal = useEffectEvent((id: string) => {
    if (id !== terminalId) {
      onTerminalId(id);
    }
  });

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    async function start() {
      await document.fonts.load(`${FONT_SIZE}px ${mono.style.fontFamily}`);
      if (signal.aborted || !container.current) {
        return;
      }
      const term = new Terminal({
        fontFamily: mono.style.fontFamily,
        fontSize: FONT_SIZE,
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
      const id = await openTerminal(projectId, getTerminalId(), term, signal);
      if (signal.aborted) {
        return;
      }
      reportTerminal(id);
      setEndpoint(`${base}/${id}`);
    }
    void start().catch((cause: unknown) => {
      if (!signal.aborted) {
        setState(new Error(errorMessage(cause, 'Could not open a terminal')));
      }
    });

    return () => {
      controller.abort();
      view.current?.term.dispose();
      view.current = null;
    };
  }, [projectId, attempt]);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (view.current && container.current) {
        view.current.term.options.theme = terminalTheme(container.current);
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [resolvedTheme]);

  // A hidden terminal keeps running in the workspace without occupying a browser connection.
  const ended = state instanceof Error || state === 'exited';
  useEffect(() => {
    const current = view.current;
    if (!active || !current || !endpoint || !container.current || ended) {
      return;
    }
    const { term, fit, cursor } = current;
    const controller = new AbortController();
    const { signal } = controller;
    const failed = () => {
      if (!signal.aborted) {
        setState(new Error('The terminal connection closed.'));
      }
    };
    let input = Promise.resolve();
    const post = (body: unknown) => {
      input = input
        .then(() =>
          sendJson(endpoint, 'POST', body, 'Could not send terminal input'),
        )
        .catch(failed);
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
    let disconnect: () => void;
    if (usesDaytona) {
      let socket: WebSocket | undefined;
      void fetchJson<{ url: string }>(
        endpoint,
        'Could not connect to the terminal',
        signal,
      )
        .then(({ url }) => {
          if (signal.aborted) {
            return;
          }
          const ws = new WebSocket(url);
          socket = ws;
          ws.binaryType = 'arraybuffer';
          ws.addEventListener(
            'open',
            () => {
              // Daytona replays retained output on reconnect.
              term.reset();
              connected();
            },
            { signal },
          );
          ws.addEventListener(
            'message',
            event => term.write(new Uint8Array(event.data)),
            { signal },
          );
          ws.addEventListener(
            'close',
            event => {
              if (event.wasClean) {
                exit();
              } else {
                failed();
              }
            },
            { signal },
          );
        })
        .catch(failed);
      const listener = term.onData(data => {
        if (socket?.readyState === WebSocket.OPEN) {
          socket.send(data);
        }
      });
      disconnect = () => {
        socket?.close();
        listener.dispose();
      };
    } else {
      const events = new EventSource(
        cursor ? `${endpoint}?after=${cursor}` : endpoint,
      );
      events.onmessage = (event: MessageEvent<string>) => {
        term.write(Uint8Array.fromBase64(event.data));
        current.cursor = event.lastEventId;
      };
      events.addEventListener('reset', event => {
        current.cursor = event.lastEventId;
        term.reset();
      });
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
      controller.abort();
      disconnect();
      resize.dispose();
      clearTimeout(resizeTimer);
      observer.disconnect();
    };
  }, [active, endpoint, ended]);

  if (state instanceof Error) {
    return (
      <Placeholder
        icon={SquareTerminalIcon}
        title="Terminal unavailable"
        description={state.message}
      >
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setScrolledUp(false);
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
