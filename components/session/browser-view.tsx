'use client';

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from 'react';
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ClockIcon,
  ExternalLinkIcon,
  GlobeIcon,
  MoreHorizontalIcon,
  MousePointerClickIcon,
  PowerIcon,
  RotateCwIcon,
  TerminalIcon,
} from '@/components/common/contour';

import {
  BrowserInspectorOverlay,
  type BrowserToolMode,
} from '@/components/session/browser-inspector';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Toggle } from '@/components/ui/toggle';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Spinner } from '@/components/ui/spinner';
import { BRAND } from '@/lib/brand';
import { workspacePort } from '@/lib/preview/target';
import { fetchJson, sendJson } from '@/lib/queries';
import { cn, errorMessage } from '@/lib/utils';
import type {
  ActivePort,
  ElementRect,
  InspectedElement,
} from '@/lib/sessions/session-types';
import type { BrowserLogEntry } from '@/ai/environment';
import {
  BROWSER_VIEWPORT,
  type BrowserAction,
  type BrowserFrame,
  type BrowserStatus,
  type BrowserViewport,
} from '@/lib/sessions/browser-protocol';

function formatSegmentedUrl(
  raw: string,
): { scheme: string; host: string; path: string; port?: number } | null {
  if (!raw || raw === 'about:blank') {
    return null;
  }
  const parsed = URL.parse(raw);
  if (!parsed) {
    return null;
  }
  const port = workspacePort(parsed);
  return {
    scheme: `${parsed.protocol}//`,
    host:
      port === undefined
        ? parsed.host
        : BRAND.slug + (parsed.port ? ':' + parsed.port : ''),
    path: parsed.pathname + parsed.search + parsed.hash || '/',
    port,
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
  onTitleChange?: (title: string) => void;
  onSendChat: (text: string) => Promise<void>;
}) {
  const [urlInput, setUrlInput] = useState('');
  const [editingUrl, setEditingUrl] = useState(false);
  const [currentUrl, setCurrentUrl] = useState('');
  const [title, setTitle] = useState('');
  const [status, setStatus] = useState<
    'connecting' | 'live' | 'closed' | 'error'
  >('connecting');
  const [errorText, setErrorText] = useState<string | null>(null);
  const [hasFrame, setHasFrame] = useState(false);
  const [viewport, setViewport] = useState<BrowserViewport>(BROWSER_VIEWPORT);
  const [displaySize, setDisplaySize] =
    useState<BrowserViewport>(BROWSER_VIEWPORT);
  const [stopping, setStopping] = useState(false);
  const stopPending = useRef(false);
  const [sending, setSending] = useState(false);
  const disconnected = status === 'closed' || status === 'error';

  const [ports, setPorts] = useState<ActivePort[]>([]);
  const [logs, setLogs] = useState<BrowserLogEntry[]>([]);
  const [showConsole, setShowConsole] = useState(false);

  const [selecting, setSelecting] = useState(false);
  const [tool, setTool] = useState<BrowserToolMode>('select');
  const [hovered, setHovered] = useState<InspectedElement | null>(null);
  const [selected, setSelected] = useState<InspectedElement | null>(null);
  const [styleEdits, setStyleEdits] = useState<Record<string, string>>({});
  const [region, setRegion] = useState<ElementRect | null>(null);
  const [strokes, setStrokes] = useState<
    Array<Array<{ x: number; y: number }>>
  >([]);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stream = useRef<EventSource | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const pendingStyle = useRef<Extract<BrowserAction, { type: 'style' }> | null>(
    null,
  );
  const [inspectorKey, setInspectorKey] = useState(0);
  const inspection = useRef(0);
  const generation = useRef(0);
  const endpoint = `/api/projects/${projectId}/browser`;
  const lastWheelRef = useRef(0);
  const lastHoverInspectRef = useRef(0);
  const hoverPendingRef = useRef(false);
  const regionOriginRef = useRef<{ x: number; y: number } | null>(null);
  const drawingRef = useRef(false);
  const notifyTitle = useEffectEvent((next: string) => onTitleChange?.(next));

  // Only adjacent, unsent style patches can merge. Resets, navigation and input retain their order.
  const postAction = useCallback(
    <T = null,>(payload: BrowserAction): Promise<T | null> => {
      if (
        stopPending.current ||
        (!stream.current && payload.type !== 'navigate')
      ) {
        return Promise.resolve(null);
      }
      if (
        payload.type === 'style' &&
        pendingStyle.current?.selector === payload.selector
      ) {
        Object.assign(pendingStyle.current.styles, payload.styles);
        return Promise.resolve(null);
      }
      pendingStyle.current = payload.type === 'style' ? payload : null;
      const epoch = generation.current;
      const request = queue.current.then(async () => {
        if (epoch !== generation.current) {
          return null;
        }
        if (pendingStyle.current === payload) {
          pendingStyle.current = null;
        }
        try {
          const result = await sendJson<T>(
            endpoint,
            'POST',
            payload,
            'Browser action failed',
          );
          if (epoch !== generation.current) {
            return null;
          }
          if (payload.type !== 'resize' && payload.type !== 'inspect') {
            setErrorText(null);
          }
          return result ?? null;
        } catch (error) {
          if (epoch !== generation.current) {
            return null;
          }
          const message = errorMessage(error, 'Failed to reach browser');
          setErrorText(
            message === 'Browser action failed' &&
              error instanceof Error &&
              'status' in error
              ? `${message} (${error.status})`
              : message,
          );
          return null;
        }
      });
      queue.current = request;
      return request;
    },
    [endpoint],
  );

  const clearLocalInspector = useCallback(() => {
    inspection.current++;
    setInspectorKey(inspection.current);
    drawingRef.current = false;
    regionOriginRef.current = null;
    setSelected(null);
    setHovered(null);
    setStyleEdits({});
    setRegion(null);
    setStrokes([]);
  }, []);

  const clearInspector = () => {
    if (selected && Object.keys(styleEdits).length) {
      void postAction({ type: 'reset-style', selector: selected.selector });
    }
    clearLocalInspector();
  };

  const disconnect = useCallback(
    (reason: 'closed' | 'error') => {
      generation.current++;
      pendingStyle.current = null;
      stream.current?.close();
      stream.current = null;
      setHasFrame(false);
      setStatus(reason);
      setErrorText(
        reason === 'error'
          ? 'Disconnected from the browser stream. Retry to reconnect.'
          : null,
      );
      clearLocalInspector();
    },
    [clearLocalInspector],
  );

  const fetchMeta = useCallback(async () => {
    try {
      const data = await fetchJson<{
        ports: ActivePort[];
        logs: BrowserLogEntry[];
      }>(endpoint, 'Failed to load browser details');
      setPorts(data.ports);
      setLogs(data.logs);
    } catch {
      // Ignore transient errors.
    }
  }, [endpoint]);

  // Fetch active ports & console logs once when the Browser tab becomes active (no background polling).
  useEffect(() => {
    if (!active) {
      return;
    }
    const timer = window.setTimeout(() => void fetchMeta(), 0);
    return () => window.clearTimeout(timer);
  }, [active, fetchMeta]);

  // Stream live screencast frames + URL/title over SSE while active.
  useEffect(() => {
    if (!active || disconnected) {
      return;
    }
    const source = new EventSource(`${endpoint}/stream`);
    stream.current = source;

    source.addEventListener('status', event => {
      if (source !== stream.current) {
        return;
      }
      const data = JSON.parse(event.data) as BrowserStatus;
      setStatus('live');
      setCurrentUrl(data.url);
      setTitle(data.title);
      if (data.title) {
        notifyTitle(data.title);
      }
      setViewport({ width: data.width, height: data.height });
    });

    source.addEventListener('frame', event => {
      if (source !== stream.current) {
        return;
      }
      const data = JSON.parse(event.data) as BrowserFrame;
      const canvas = canvasRef.current;
      if (!canvas) {
        return;
      }
      const img = new window.Image();
      img.onload = () => {
        if (source !== stream.current) {
          return;
        }
        if (canvas.width !== data.width || canvas.height !== data.height) {
          canvas.width = data.width;
          canvas.height = data.height;
        }
        const ctx = canvas.getContext('2d');
        ctx?.drawImage(img, 0, 0, canvas.width, canvas.height);
        setHasFrame(true);
        setStatus('live');
      };
      img.src = `data:image/jpeg;base64,${data.data}`;
    });

    source.addEventListener('closed', () => {
      if (source === stream.current) {
        disconnect('closed');
      }
    });
    source.onerror = () => {
      if (
        source === stream.current &&
        source.readyState === EventSource.CLOSED
      ) {
        disconnect('error');
      }
    };

    return () => {
      source.close();
      stream.current = null;
      setHasFrame(false);
    };
  }, [endpoint, active, disconnected, disconnect]);

  // Keep Chromium's viewport size synced edge-to-edge with the right-pane stage.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !active || stopping) {
      return;
    }
    let debounceTimer: number | undefined;
    const syncSize = () => {
      const rect = stage.getBoundingClientRect();
      if (!rect.width || !rect.height) {
        return;
      }
      // Keep desktop layouts on narrow panes and bound both viewport dimensions.
      const scale = rect.width < 960 ? 960 / rect.width : 1;
      const w = Math.max(960, Math.min(1920, Math.round(rect.width * scale)));
      const h = Math.max(480, Math.min(1200, Math.round(rect.height * scale)));
      setDisplaySize({ width: rect.width, height: rect.height });
      window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        if (status === 'live') {
          void postAction({ type: 'resize', width: w, height: h });
        }
      }, 180);
    };
    const ro = new ResizeObserver(syncSize);
    ro.observe(stage);
    syncSize();
    return () => {
      ro.disconnect();
      window.clearTimeout(debounceTimer);
    };
  }, [active, status, stopping, postAction]);

  const toViewportCoords = (event: React.MouseEvent<HTMLElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return null;
    }
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) {
      return null;
    }
    const x = Math.round(
      ((event.clientX - rect.left) / rect.width) * viewport.width,
    );
    const y = Math.round(
      ((event.clientY - rect.top) / rect.height) * viewport.height,
    );
    return {
      x: Math.max(0, Math.min(viewport.width, x)),
      y: Math.max(0, Math.min(viewport.height, y)),
    };
  };

  const handleReconnect = () => {
    setStatus('connecting');
    setErrorText(null);
  };

  const navigateToUrl = (url: string) => {
    setEditingUrl(false);
    clearInspector();
    if (disconnected) {
      handleReconnect();
    }
    void postAction({ type: 'navigate', url });
  };

  const handleNavigate = (event: React.FormEvent) => {
    event.preventDefault();
    const target = urlInput.trim();
    if (target) {
      navigateToUrl(target);
    } else {
      setEditingUrl(false);
    }
  };

  const navigateHistory = (type: 'back' | 'forward' | 'reload') => {
    clearInspector();
    void postAction({ type });
  };

  const lastPreview = useRef<typeof preview>(undefined);
  const openPreview = useEffectEvent(navigateToUrl);
  useEffect(() => {
    if (!active || stopping || !preview || preview === lastPreview.current) {
      return;
    }
    lastPreview.current = preview;
    openPreview(preview.url);
  }, [active, preview, stopping]);

  const handleMouseMove = (event: React.MouseEvent<HTMLCanvasElement>) => {
    const coords = toViewportCoords(event);
    if (!coords) {
      return;
    }

    if (selecting && tool === 'region' && regionOriginRef.current) {
      const origin = regionOriginRef.current;
      setRegion({
        x: Math.min(origin.x, coords.x),
        y: Math.min(origin.y, coords.y),
        width: Math.abs(coords.x - origin.x),
        height: Math.abs(coords.y - origin.y),
      });
      return;
    }

    if (selecting && tool === 'draw' && drawingRef.current) {
      setStrokes(prev => {
        const copy = [...prev];
        copy[copy.length - 1] = [...copy[copy.length - 1], coords];
        return copy;
      });
      return;
    }

    if (!selecting || tool !== 'select' || selected) {
      return;
    }
    const now = Date.now();
    if (hoverPendingRef.current || now - lastHoverInspectRef.current < 120) {
      return;
    }
    lastHoverInspectRef.current = now;
    hoverPendingRef.current = true;
    const request = inspection.current;
    void postAction<{ element: InspectedElement | null }>({
      type: 'inspect',
      ...coords,
    })
      .then(res => {
        if (res && request === inspection.current) {
          setHovered(res.element);
        }
      })
      .finally(() => {
        hoverPendingRef.current = false;
      });
  };

  const handleMouseDown = (event: React.MouseEvent<HTMLCanvasElement>) => {
    if (event.button !== 0) {
      event.preventDefault();
      return;
    }
    if (!selecting || sending) {
      return;
    }
    const coords = toViewportCoords(event);
    if (!coords) {
      return;
    }
    if (tool === 'region') {
      clearInspector();
      regionOriginRef.current = coords;
      setRegion({ x: coords.x, y: coords.y, width: 0, height: 0 });
    } else if (tool === 'draw') {
      drawingRef.current = true;
      setStrokes(prev => [...prev, [coords]]);
    }
  };

  const handleMouseUp = () => {
    if (regionOriginRef.current) {
      regionOriginRef.current = null;
      setRegion(prev =>
        prev && prev.width > 8 && prev.height > 8 ? prev : null,
      );
    }
    drawingRef.current = false;
  };

  const handleMouseClick = (event: React.MouseEvent<HTMLCanvasElement>) => {
    if (sending || event.button > 2) {
      return;
    }
    event.currentTarget.focus();
    const coords = toViewportCoords(event);
    if (!coords) {
      return;
    }

    if (selecting) {
      if (tool !== 'select' || event.button !== 0) {
        return;
      }
      clearInspector();
      const request = inspection.current;
      void postAction<{ element: InspectedElement | null }>({
        type: 'inspect',
        ...coords,
      }).then(res => {
        if (request === inspection.current && res?.element) {
          setSelected(res.element);
          setHovered(null);
        }
      });
      return;
    }

    const button =
      event.button === 2 ? 'right' : event.button === 1 ? 'middle' : 'left';
    void postAction({
      type: 'click',
      ...coords,
      button,
      clickCount: Math.min(3, Math.max(1, event.detail)),
    });
  };

  const handleWheel = (event: React.WheelEvent<HTMLCanvasElement>) => {
    if (sending) {
      return;
    }
    const now = Date.now();
    if (now - lastWheelRef.current < 80) {
      return;
    }
    lastWheelRef.current = now;
    const coords = toViewportCoords(event);
    if (!coords) {
      return;
    }
    if (selecting) {
      clearInspector();
    }
    void postAction({
      type: 'wheel',
      ...coords,
      deltaX: Math.round(event.deltaX),
      deltaY: Math.round(event.deltaY),
    });
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLCanvasElement>) => {
    if (selecting) {
      if (event.key === 'Escape' && !sending) {
        clearInspector();
      }
      return;
    }
    if (event.metaKey || event.ctrlKey) {
      return;
    }
    if (event.key.length === 1) {
      event.preventDefault();
      void postAction({ type: 'text', text: event.key });
      return;
    }
    if (
      [
        'Enter',
        'Backspace',
        'Delete',
        'Tab',
        'Escape',
        'ArrowUp',
        'ArrowDown',
        'ArrowLeft',
        'ArrowRight',
        'Home',
        'End',
        'PageUp',
        'PageDown',
      ].includes(event.key)
    ) {
      event.preventDefault();
      void postAction({ type: 'key', key: event.key });
    }
  };

  const updateStyles = async (styles: Record<string, string> | null) => {
    if (!selected) {
      return;
    }
    const { selector } = selected;
    const request = inspection.current;
    setStyleEdits(previous => (styles ? { ...previous, ...styles } : {}));
    const result = await postAction<{ rect: ElementRect | null }>(
      styles
        ? { type: 'style', selector, styles }
        : { type: 'reset-style', selector },
    );
    const rect = result?.rect;
    if (rect && request === inspection.current) {
      setSelected(previous =>
        previous?.selector === selector ? { ...previous, rect } : previous,
      );
    }
  };

  const handleSubmitInspectorPrompt = async (description: string) => {
    const request = inspection.current;
    const lines: string[] = [];
    if (description) {
      lines.push(description);
    } else {
      lines.push(
        'Apply the style changes I previewed on the selected element.',
      );
    }

    lines.push('', `Page: ${currentUrl || 'about:blank'}`);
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

  const handleStop = async () => {
    if (stopPending.current) {
      return;
    }
    stopPending.current = true;
    setStopping(true);
    generation.current++;
    pendingStyle.current = null;
    try {
      await queue.current;
      await sendJson(endpoint, 'DELETE', undefined, 'Could not stop browser');
      disconnect('closed');
    } catch (error) {
      setErrorText(errorMessage(error, 'Could not stop browser'));
    } finally {
      stopPending.current = false;
      setStopping(false);
    }
  };

  const segmented = formatSegmentedUrl(currentUrl);
  const matchedPort = segmented?.port
    ? ports.find(p => p.port === segmented.port)
    : ports[0];
  const previewUrl =
    matchedPort?.previewUrl &&
    matchedPort.previewUrl + (segmented?.port ? segmented.path : '');
  const errorCount = logs.filter(
    l =>
      l.level === 'error' || l.level === 'pageerror' || l.level === 'network',
  ).length;
  const scaleX = displaySize.width / viewport.width;
  const scaleY = displaySize.height / viewport.height;

  return (
    <div inert={stopping} className="flex h-full flex-col bg-background">
      <div className="flex h-11 shrink-0 items-center gap-1.5 border-b border-border/70 px-2">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Back"
          disabled={status !== 'live'}
          onClick={() => navigateHistory('back')}
        >
          <ArrowLeftIcon className="size-3.5" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Forward"
          disabled={status !== 'live'}
          onClick={() => navigateHistory('forward')}
        >
          <ArrowRightIcon className="size-3.5" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Reload"
          disabled={status !== 'live'}
          onClick={() => navigateHistory('reload')}
        >
          <RotateCwIcon className="size-3.5" />
        </Button>

        <DropdownMenu onOpenChange={open => open && void fetchMeta()}>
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
                    {entry.process || 'Live'}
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
          {editingUrl ? (
            <Input
              value={urlInput}
              onChange={event => setUrlInput(event.target.value)}
              onBlur={() => setEditingUrl(false)}
              placeholder="http://localhost:3000"
              aria-label="Browser URL"
              className="h-7 bg-muted/40 font-mono text-xs md:text-xs"
              autoFocus
            />
          ) : (
            <Button
              variant="outline"
              size="xs"
              aria-label="Edit browser URL"
              onClick={() => {
                setUrlInput(
                  currentUrl === 'about:blank'
                    ? (ports[0]?.url ?? '')
                    : currentUrl,
                );
                setEditingUrl(true);
              }}
              className="h-7 w-full justify-start gap-0.5 overflow-hidden bg-muted/40 font-mono font-normal text-muted-foreground"
            >
              {segmented ? (
                <>
                  <span className="shrink-0 opacity-65">
                    {segmented.scheme}
                  </span>
                  <span className="shrink-0 rounded bg-primary/10 px-1 py-0.5 text-primary">
                    {segmented.host}
                  </span>
                  <span className="truncate text-foreground/80">
                    {segmented.path}
                  </span>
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
          disabled={status !== 'live'}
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
            {matchedPort && previewUrl ? (
              <DropdownMenuItem
                onClick={() =>
                  window.open(previewUrl, '_blank', 'noopener,noreferrer')
                }
              >
                <ExternalLinkIcon className="size-3.5" />
                Open port {matchedPort.port} in new tab
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuCheckboxItem
              checked={showConsole}
              onCheckedChange={checked => {
                if (checked) {
                  void fetchMeta();
                }
                setShowConsole(checked);
              }}
            >
              <TerminalIcon className="size-3.5" />
              Console
              {errorCount > 0 && (
                <Badge variant="destructive">{errorCount}</Badge>
              )}
            </DropdownMenuCheckboxItem>
            <DropdownMenuSeparator />
            {status === 'live' ? (
              <DropdownMenuItem onClick={() => void handleStop()}>
                <PowerIcon className="size-3.5" />
                Stop browser
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem onClick={handleReconnect}>
                <RotateCwIcon className="size-3.5" />
                Start browser
              </DropdownMenuItem>
            )}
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
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-black"
      >
        <canvas
          ref={canvasRef}
          width={viewport.width}
          height={viewport.height}
          tabIndex={0}
          onClick={handleMouseClick}
          onAuxClick={handleMouseClick}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          onMouseLeave={() => {
            if (!selected) {
              setHovered(null);
            }
            handleMouseUp();
          }}
          onWheel={handleWheel}
          onKeyDown={handleKeyDown}
          onContextMenu={event => event.preventDefault()}
          aria-label={
            title ? `Live browser: ${title}` : 'Live browser viewport'
          }
          className={cn(
            'size-full block outline-none',
            selecting ? 'cursor-crosshair' : 'cursor-default',
          )}
          style={{ display: hasFrame ? 'block' : 'none' }}
        />

        {selecting ? (
          <BrowserInspectorOverlay
            visible={hasFrame}
            viewportWidth={viewport.width}
            viewportHeight={viewport.height}
            scaleX={scaleX}
            scaleY={scaleY}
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
            onStyleChange={(prop, value) =>
              void updateStyles({ [prop]: value })
            }
            onResetStyles={() => void updateStyles(null)}
            onClear={clearInspector}
            onSubmitPrompt={handleSubmitInspectorPrompt}
          />
        ) : null}

        {!hasFrame ? (
          <div className="flex max-w-sm flex-col items-center gap-2.5 px-6 text-center text-sm text-muted-foreground">
            {!disconnected ? (
              <>
                <Spinner className="size-5" />
                <p>Connecting to the session browser…</p>
              </>
            ) : status === 'closed' ? (
              <>
                <GlobeIcon className="size-6 opacity-60" />
                <p>Browser is stopped.</p>
                <Button size="sm" variant="outline" onClick={handleReconnect}>
                  Start browser
                </Button>
              </>
            ) : (
              <>
                <GlobeIcon className="size-6 opacity-60" />
                <p>Could not connect to Chromium.</p>
                <Button size="sm" variant="outline" onClick={handleReconnect}>
                  Retry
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
                  entry.level === 'error' ||
                    entry.level === 'pageerror' ||
                    entry.level === 'network'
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
