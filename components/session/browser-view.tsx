'use client';

import {
  type MouseEvent,
  type PointerEvent,
  type SubmitEvent,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from 'react';

import type { BrowserLogEntry } from '@/ai/environment';
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ClockIcon,
  ExternalLinkIcon,
  GlobeIcon,
  MoreHorizontalIcon,
  MousePointerClickIcon,
  RotateCwIcon,
  TerminalIcon,
} from '@/components/common/contour';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Spinner } from '@/components/ui/spinner';
import { Toggle } from '@/components/ui/toggle';
import { BRAND } from '@/lib/brand';
import {
  type ElementRect,
  type InspectedElement,
  previewMessage,
} from '@/lib/preview/messages';
import { workspacePort } from '@/lib/preview/target';
import { fetchJson, sendJson } from '@/lib/queries';
import type { ActivePort } from '@/lib/sessions/session-types';
import { cn, errorMessage } from '@/lib/utils';

import {
  BrowserInspectorOverlay,
  type BrowserToolMode,
  type Point,
} from './browser-inspector';

type Preview =
  | { status: 'loading' | 'empty' }
  | {
      status: 'open';
      location: string;
      origin: string;
      url: URL;
      ready: boolean;
    };

type PreviewAction =
  | ({ type: 'inspect'; select: boolean } & Point)
  | ({ type: 'scroll'; dx: number; dy: number } & Point)
  | { type: 'style'; selector: string; styles: Record<string, string> }
  | { type: 'reset-style'; selector: string };

function isConsoleError({ level }: BrowserLogEntry) {
  return level === 'error' || level === 'pageerror' || level === 'network';
}

function viewportPoint(event: MouseEvent<HTMLElement>): Point {
  const rect = event.currentTarget.getBoundingClientRect();
  return {
    x: Math.round(event.clientX - rect.left),
    y: Math.round(event.clientY - rect.top),
  };
}

export function BrowserView({
  projectId,
  active,
  preview,
  onTitleChange,
  onSendChat,
}: {
  projectId: string;
  active: boolean;
  preview?: { url: string };
  onTitleChange: (title: string) => void;
  onSendChat: (text: string) => Promise<void>;
}) {
  const [urlDraft, setUrlDraft] = useState<string | null>(null);
  const [page, setPage] = useState<Preview>({ status: 'loading' });
  const frame = page.status === 'open' ? page : null;
  const loading = page.status === 'loading';
  const currentUrl = frame?.url.href ?? '';
  const [errorText, setErrorText] = useState<string | null>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [history, setHistory] = useState<{ entries: string[]; index: number }>({
    entries: [],
    index: -1,
  });
  const [sending, setSending] = useState(false);
  const [ports, setPorts] = useState<ActivePort[]>([]);
  const [logs, setLogs] = useState<BrowserLogEntry[]>([]);
  const [showConsole, setShowConsole] = useState(false);

  const [selecting, setSelecting] = useState(false);
  const [tool, setTool] = useState<BrowserToolMode>('select');
  const [hovered, setHovered] = useState<InspectedElement | null>(null);
  const [selected, setSelected] = useState<InspectedElement | null>(null);
  const [styleEdits, setStyleEdits] = useState<Record<string, string>>({});
  const [region, setRegion] = useState<ElementRect | null>(null);
  const [strokes, setStrokes] = useState<Array<Point[]>>([]);

  const stageRef = useRef<HTMLDivElement>(null);
  const iframe = useRef<HTMLIFrameElement>(null);
  const navigation = useRef<AbortController | null>(null);
  const [inspectorKey, setInspectorKey] = useState(0);
  const inspection = useRef(0);
  const endpoint = `/api/projects/${projectId}/browser`;
  const drag = useRef<Point | null>(null);
  const postAction = (action: PreviewAction) => {
    if (frame) {
      iframe.current?.contentWindow?.postMessage(
        { ...action, id: inspection.current },
        frame.origin,
      );
    }
  };

  const clearLocalInspector = useCallback(() => {
    inspection.current++;
    setInspectorKey(inspection.current);
    drag.current = null;
    setSelected(null);
    setHovered(null);
    setStyleEdits({});
    setRegion(null);
    setStrokes([]);
  }, []);

  const clearInspector = () => {
    if (selected && Object.keys(styleEdits).length) {
      postAction({ type: 'reset-style', selector: selected.selector });
    }
    clearLocalInspector();
  };

  const fetchMeta = async (signal?: AbortSignal) => {
    const result = await fetchJson<{ ports: ActivePort[] }>(
      endpoint,
      'Could not list workspace apps.',
      signal,
    );
    signal?.throwIfAborted();
    setPorts(result.ports);
    return result.ports;
  };

  const recordPage = (next: string, index?: number) => {
    setHistory(prev => {
      if (index !== undefined) {
        return { ...prev, index };
      }
      if (prev.entries[prev.index] === next) {
        return prev;
      }
      const entries = [...prev.entries.slice(0, prev.index + 1), next];
      return { entries, index: entries.length - 1 };
    });
  };

  const navigateToUrl = async (input?: string, index?: number) => {
    navigation.current?.abort();
    const controller = new AbortController();
    navigation.current = controller;
    const { signal } = controller;
    setUrlDraft(null);
    setErrorText(null);
    setPage({ status: 'loading' });
    setSelecting(false);
    clearLocalInspector();
    setLogs([]);
    try {
      const address = input || (await fetchMeta(signal))[0]?.url;
      signal.throwIfAborted();
      if (!address) {
        setPage({ status: 'empty' });
        return;
      }
      const target = /^https?:\/\//i.test(address)
        ? address
        : 'http://' + address;
      const { location } = await sendJson<{ location: string }>(
        endpoint,
        'POST',
        { url: target },
        'Could not open this preview.',
        signal,
      );
      signal.throwIfAborted();
      const url = new URL(target);
      setPage({
        status: 'open',
        location,
        origin: new URL(location).origin,
        url,
        ready: false,
      });
      recordPage(url.href, index);
    } catch (error) {
      if (!signal.aborted) {
        setPage({ status: 'empty' });
        setErrorText(errorMessage(error, 'Could not open this preview.'));
      }
    }
  };

  const openPreview = useEffectEvent(navigateToUrl);
  const lastPreview = useRef<typeof preview>(undefined);
  useEffect(() => {
    if (
      active &&
      (!navigation.current || (preview && preview !== lastPreview.current))
    ) {
      lastPreview.current = preview;
      void openPreview(preview?.url);
    }
  }, [active, preview]);

  const receive = useEffectEvent((event: MessageEvent) => {
    if (
      !frame ||
      event.source !== iframe.current?.contentWindow ||
      event.origin !== frame.origin
    ) {
      return;
    }
    const result = previewMessage.safeParse(event.data);
    if (!result.success) {
      return;
    }
    const data = result.data;
    if (data.type === 'console') {
      setLogs(prev => [
        ...prev.slice(-79),
        { level: data.level, text: data.text, at: Date.now() },
      ]);
    } else if (data.type === 'page') {
      const url = new URL(frame.url.origin + data.path);
      onTitleChange(data.title || 'Browser');
      if (!frame.ready || url.href !== currentUrl) {
        setPage({ ...frame, url, ready: true });
      }
      if (url.href !== currentUrl) {
        clearLocalInspector();
        recordPage(url.href);
      }
    } else if (selecting && data.id === inspection.current) {
      if (data.type === 'inspection') {
        if (data.select) {
          setSelected(data.element);
          setHovered(null);
        } else if (!selected) {
          setHovered(data.element);
        }
      } else {
        const rect = data.rect;
        if (rect) {
          setSelected(prev => prev && { ...prev, rect });
        }
      }
    }
  });

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width && height) {
        setViewport({ width, height });
      }
    });
    observer.observe(stageRef.current!);
    const listener = (event: MessageEvent) => receive(event);
    window.addEventListener('message', listener);
    return () => {
      navigation.current?.abort();
      navigation.current = null;
      observer.disconnect();
      window.removeEventListener('message', listener);
    };
  }, []);

  const handleNavigate = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const target = urlDraft?.trim();
    if (target) {
      void navigateToUrl(target);
    } else {
      setUrlDraft(null);
    }
  };

  const navigateHistory = (step: number) => {
    const index = history.index + step;
    void navigateToUrl(history.entries[index], index >= 0 ? index : undefined);
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const coords = viewportPoint(event);

    if (tool === 'region' && drag.current) {
      const origin = drag.current;
      setRegion({
        x: Math.min(origin.x, coords.x),
        y: Math.min(origin.y, coords.y),
        width: Math.abs(coords.x - origin.x),
        height: Math.abs(coords.y - origin.y),
      });
      return;
    }

    if (tool === 'draw' && drag.current) {
      setStrokes(prev => prev.with(-1, [...prev[prev.length - 1], coords]));
      return;
    }

    if (tool !== 'select' || selected) {
      return;
    }
    postAction({ type: 'inspect', ...coords, select: false });
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      event.preventDefault();
      return;
    }
    if (sending) {
      return;
    }
    if (tool !== 'select') {
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    const coords = viewportPoint(event);
    if (tool === 'region') {
      clearInspector();
      drag.current = coords;
      setRegion({ x: coords.x, y: coords.y, width: 0, height: 0 });
    } else if (tool === 'draw') {
      drag.current = coords;
      setStrokes(prev => [...prev, [coords]]);
    }
  };

  const handlePointerUp = () => {
    drag.current = null;
    if (tool === 'region') {
      setRegion(prev =>
        prev && prev.width > 8 && prev.height > 8 ? prev : null,
      );
    }
  };

  const updateStyles = (styles: Record<string, string> | null) => {
    if (!selected) {
      return;
    }
    setStyleEdits(prev => (styles ? { ...prev, ...styles } : {}));
    const { selector } = selected;
    postAction(
      styles
        ? { type: 'style', selector, styles }
        : { type: 'reset-style', selector },
    );
  };

  const handleSubmitInspectorPrompt = async (description: string) => {
    const request = inspection.current;
    const lines = [
      description ||
        'Apply the style changes I previewed on the selected element.',
      '',
      `Page: ${currentUrl}`,
    ];
    if (selected) {
      lines.push(
        `Selected element: \`<${selected.tagName}>\` (\`${selected.selector}\`)${selected.componentHint ? ` · component \`${selected.componentHint}\`` : ''}`,
      );
      if (selected.text) {
        lines.push(`Text: "${selected.text}"`);
      }
      const editEntries = Object.entries(styleEdits);
      if (editEntries.length) {
        lines.push('Requested style changes:');
        for (const [prop, val] of editEntries) {
          lines.push(`- \`${prop}: ${val}\``);
        }
      }
    } else if (region) {
      lines.push(
        `Selected viewport region: x=${region.x}, y=${region.y}, ${region.width}×${region.height} (in ${viewport.width}×${viewport.height} viewport)`,
      );
    }
    if (strokes.length) {
      lines.push(
        `Freehand annotations in the ${viewport.width}×${viewport.height} viewport (x,y from top left):`,
      );
      for (const points of strokes) {
        const step = Math.max(1, Math.ceil(points.length / 100));
        const sampled = points.filter(
          (_, i) => i % step === 0 || i === points.length - 1,
        );
        lines.push(`- ${sampled.map(({ x, y }) => `${x},${y}`).join(' ')}`);
      }
    }
    setSending(true);
    try {
      await onSendChat(lines.join('\n'));
      if (request === inspection.current) {
        setErrorText(null);
        clearInspector();
      }
    } catch (error) {
      if (request === inspection.current) {
        setErrorText(
          errorMessage(error, 'Could not send the change. Try again.'),
        );
      }
    } finally {
      setSending(false);
    }
  };

  const url = frame?.url;
  const port = url && workspacePort(url);
  const path = url && url.pathname + url.search + url.hash;
  const errorCount = logs.filter(isConsoleError).length;
  return (
    <div className="flex h-full flex-col bg-background">
      <div className="flex h-11 shrink-0 items-center gap-1.5 border-b border-border/70 px-2">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Back"
          disabled={history.index <= 0}
          onClick={() => navigateHistory(-1)}
        >
          <ArrowLeftIcon className="size-3.5" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Forward"
          disabled={history.index >= history.entries.length - 1}
          onClick={() => navigateHistory(1)}
        >
          <ArrowRightIcon className="size-3.5" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Reload"
          disabled={loading}
          onClick={() => navigateHistory(0)}
        >
          <RotateCwIcon className="size-3.5" />
        </Button>

        <DropdownMenu
          onOpenChange={open =>
            open &&
            void fetchMeta().catch(() =>
              setErrorText('Could not list workspace apps.'),
            )
          }
        >
          <DropdownMenuTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="Active ports"
                title="Active dev server ports"
                className="relative"
              >
                <ClockIcon className="size-3.5" />
                {ports.length > 0 ? (
                  <span className="absolute top-1 right-1 size-1.5 rounded-full bg-emerald-500" />
                ) : null}
              </Button>
            }
          />
          <DropdownMenuContent align="start" className="w-64">
            <div className="px-2 py-1.5 text-[11px] font-medium text-muted-foreground">
              Active ports
            </div>
            {ports.length ? (
              ports.map(entry => (
                <DropdownMenuItem
                  key={entry.port}
                  onClick={() => navigateToUrl(entry.url)}
                  className="flex items-center justify-between gap-2"
                >
                  <span className="flex items-center gap-2 font-mono text-xs">
                    <span className="size-1.5 rounded-full bg-emerald-500" />:
                    {entry.port}
                  </span>
                  <span className="truncate text-[11px] text-muted-foreground">
                    Live
                  </span>
                </DropdownMenuItem>
              ))
            ) : (
              <div className="px-2 py-2 text-xs text-muted-foreground">
                No listening web servers detected.
              </div>
            )}
          </DropdownMenuContent>
        </DropdownMenu>

        <form onSubmit={handleNavigate} className="min-w-0 flex-1">
          {urlDraft !== null ? (
            <Input
              value={urlDraft}
              onChange={event => setUrlDraft(event.target.value)}
              onBlur={() => setUrlDraft(null)}
              placeholder="http://localhost:3000"
              aria-label="Browser URL"
              className="h-7 bg-muted/40 font-mono text-xs md:text-xs"
              autoFocus
            />
          ) : (
            <Button
              variant="outline"
              size="xs"
              type="button"
              aria-label="Edit browser URL"
              onClick={() => setUrlDraft(currentUrl || ports[0]?.url || '')}
              className="h-7 w-full justify-start gap-0.5 overflow-hidden bg-muted/40 font-mono font-normal text-muted-foreground"
            >
              {url ? (
                <>
                  <span className="shrink-0 opacity-65">
                    {`${url.protocol}//`}
                  </span>
                  <span className="shrink-0 rounded bg-primary/10 px-1 py-0.5 text-primary">
                    {port ? `${BRAND.slug}:${port}` : url.host}
                  </span>
                  <span className="truncate text-foreground/80">{path}</span>
                </>
              ) : (
                <span className="truncate opacity-60">
                  {ports[0]
                    ? ports[0].url
                    : 'Enter a URL (e.g. http://localhost:3000)'}
                </span>
              )}
            </Button>
          )}
        </form>

        <Toggle
          size="sm"
          disabled={!frame?.ready}
          pressed={selecting}
          onPressedChange={next => {
            if (!next) {
              clearInspector();
            }
            setSelecting(next);
          }}
          className="h-7 gap-1.5 px-2 text-xs text-muted-foreground aria-pressed:bg-primary/10 aria-pressed:text-primary"
        >
          <MousePointerClickIcon className="size-3.5" />
          {selecting ? 'Selecting' : 'Select'}
        </Toggle>

        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="Browser options"
              >
                <MoreHorizontalIcon className="size-3.5" />
              </Button>
            }
          />
          <DropdownMenuContent align="end" className="w-52">
            {frame && path && (
              <DropdownMenuItem
                render={
                  <a
                    href={frame.origin + path}
                    target="_blank"
                    rel="noopener noreferrer"
                  />
                }
              >
                <ExternalLinkIcon className="size-3.5" />
                Open port {port} in new tab
              </DropdownMenuItem>
            )}
            <DropdownMenuCheckboxItem
              checked={showConsole}
              onCheckedChange={setShowConsole}
            >
              <TerminalIcon className="size-3.5" />
              Console
              {errorCount > 0 && (
                <Badge variant="destructive">{errorCount}</Badge>
              )}
            </DropdownMenuCheckboxItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {errorText ? (
        <Alert
          variant="destructive"
          className="rounded-none border-x-0 border-t-0 px-3 py-1.5"
        >
          <AlertDescription className="text-xs">{errorText}</AlertDescription>
        </Alert>
      ) : null}

      <div
        ref={stageRef}
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden"
      >
        {frame && (
          <iframe
            ref={iframe}
            title="Workspace preview"
            src={frame.location}
            sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-downloads"
            referrerPolicy="no-referrer"
            className="size-full border-0 bg-white"
          />
        )}
        {selecting && frame?.ready ? (
          <>
            <div
              className="absolute inset-0 touch-none cursor-crosshair outline-none"
              tabIndex={0}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              onLostPointerCapture={handlePointerUp}
              onPointerLeave={() => setHovered(null)}
              onClick={event => {
                if (tool === 'select' && !sending) {
                  clearInspector();
                  postAction({
                    type: 'inspect',
                    ...viewportPoint(event),
                    select: true,
                  });
                }
              }}
              onWheel={event => {
                clearInspector();
                postAction({
                  type: 'scroll',
                  ...viewportPoint(event),
                  dx: event.deltaX,
                  dy: event.deltaY,
                });
              }}
              onKeyDown={event => {
                if (event.key === 'Escape' && !sending) {
                  clearInspector();
                  setSelecting(false);
                }
              }}
            />
            <BrowserInspectorOverlay
              viewportWidth={viewport.width}
              viewportHeight={viewport.height}
              tool={tool}
              key={inspectorKey}
              sending={sending}
              onToolChange={next => {
                if (tool !== next) {
                  clearInspector();
                }
                setTool(next);
              }}
              hovered={hovered}
              selected={selected}
              region={region}
              strokes={strokes}
              styleEdits={styleEdits}
              onStyleChange={(prop, value) => updateStyles({ [prop]: value })}
              onResetStyles={() => updateStyles(null)}
              onClear={clearInspector}
              onSubmitPrompt={handleSubmitInspectorPrompt}
            />
          </>
        ) : null}

        {!frame ? (
          <div className="flex max-w-sm flex-col items-center gap-2.5 px-6 text-center text-sm text-muted-foreground">
            {loading ? (
              <Spinner className="size-5" />
            ) : (
              <>
                <GlobeIcon className="size-6 opacity-60" />
                <p>Start a workspace app or enter its localhost URL.</p>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void navigateToUrl()}
                >
                  Refresh ports
                </Button>
              </>
            )}
            {ports.length > 0 ? (
              <div className="mt-1 flex flex-wrap justify-center gap-1.5">
                {ports.map(entry => (
                  <Button
                    key={entry.port}
                    size="xs"
                    variant="secondary"
                    onClick={() => navigateToUrl(entry.url)}
                    className="font-mono"
                  >
                    Open :{entry.port}
                  </Button>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {showConsole ? (
        <ScrollArea
          className="shrink-0 border-t bg-muted/40 font-mono text-[11px]"
          viewportProps={{
            'aria-label': 'Browser console',
            className: 'max-h-40 px-3 py-2',
          }}
        >
          {logs.length ? (
            logs.map((entry, idx) => (
              <div
                key={`${entry.at}:${idx}`}
                className={cn(
                  'truncate py-0.5',
                  isConsoleError(entry)
                    ? 'text-destructive'
                    : entry.level === 'warn'
                      ? 'text-chart-3'
                      : 'text-muted-foreground',
                )}
              >
                <span className="mr-2 uppercase opacity-60">
                  [{entry.level}]
                </span>
                {entry.text}
              </div>
            ))
          ) : (
            <div className="text-muted-foreground">
              No console messages yet.
            </div>
          )}
        </ScrollArea>
      ) : null}
    </div>
  );
}
