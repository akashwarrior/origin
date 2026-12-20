"use client";

import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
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
} from "@/components/common/contour";

import {
  BrowserInspectorOverlay,
  type BrowserToolMode,
} from "@/components/session/browser-inspector";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Toggle } from "@/components/ui/toggle";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { BRAND } from "@/lib/brand";
import { cn } from "@/lib/utils";
import type { ActivePort, ElementRect, InspectedElement } from "@/lib/sessions/session-types";

type BrowserViewport = { width: number; height: number };

type BrowserLog = {
  level: string;
  text: string;
  at: number;
};

const DEFAULT_VIEWPORT: BrowserViewport = { width: 1280, height: 800 };

/** Parses a browser URL into scheme + host/origin badge + path for display in the URL bar. */
function formatSegmentedUrl(raw: string): { scheme: string; host: string; path: string; port?: number } | null {
  if (!raw || raw === "about:blank") return null;
  try {
    const parsed = new URL(raw);
    const isLocal = ["localhost", "127.0.0.1", "0.0.0.0"].includes(parsed.hostname);
    const port = parsed.port ? Number(parsed.port) : undefined;
    const host = isLocal ? `${BRAND.slug.toLowerCase()}${port ? `:${port}` : ""}` : parsed.host;
    return {
      scheme: `${parsed.protocol}//`,
      host,
      path: `${parsed.pathname}${parsed.search}${parsed.hash}` || "/",
      port: isLocal ? port ?? (parsed.protocol === "https:" ? 443 : 80) : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * Devin-style live browser view for the session machine's headless Chromium:
 * edge-to-edge auto-resized viewport, active port switcher, Selecting mode with
 * blue alignment guides + live CSS Style Inspector + "Describe a change..." composer.
 */
export function BrowserView({
  projectId,
  active,
  onTitleChange,
  onSendChat,
}: {
  projectId: string;
  active: boolean;
  onTitleChange?: (title: string) => void;
  onSendChat?: (text: string) => void;
}) {
  const [urlInput, setUrlInput] = useState("");
  const [editingUrl, setEditingUrl] = useState(false);
  const [currentUrl, setCurrentUrl] = useState("");
  const [title, setTitle] = useState("");
  const [status, setStatus] = useState<"connecting" | "live" | "closed" | "error">("connecting");
  const [errorText, setErrorText] = useState<string | null>(null);
  const [hasFrame, setHasFrame] = useState(false);
  const [viewport, setViewport] = useState<BrowserViewport>(DEFAULT_VIEWPORT);
  const [displaySize, setDisplaySize] = useState<BrowserViewport>(DEFAULT_VIEWPORT);
  const [connectSeq, setConnectSeq] = useState(0);

  const [ports, setPorts] = useState<ActivePort[]>([]);
  const [logs, setLogs] = useState<BrowserLog[]>([]);
  const [showConsole, setShowConsole] = useState(false);

  const [selecting, setSelecting] = useState(false);
  const [tool, setTool] = useState<BrowserToolMode>("select");
  const [hovered, setHovered] = useState<InspectedElement | null>(null);
  const [selected, setSelected] = useState<InspectedElement | null>(null);
  const [styleEdits, setStyleEdits] = useState<Record<string, string>>({});
  const [region, setRegion] = useState<ElementRect | null>(null);
  const [strokes, setStrokes] = useState<Array<Array<{ x: number; y: number }>>>([]);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const urlInputRef = useRef<HTMLInputElement | null>(null);
  const lastWheelRef = useRef(0);
  const lastHoverInspectRef = useRef(0);
  const hoverPendingRef = useRef(false);
  const regionOriginRef = useRef<{ x: number; y: number } | null>(null);
  const drawingRef = useRef(false);
  const notifyTitle = useEffectEvent((next: string) => onTitleChange?.(next));

  const postAction = useCallback(
    async <T = null>(payload: Record<string, unknown>): Promise<T | null> => {
      try {
        const res = await fetch(`/api/projects/${projectId}/browser`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          const data = (await res.json().catch(() => null)) as { error?: string } | null;
          setErrorText(data?.error ?? `Browser action failed (${res.status})`);
          return null;
        }
        setErrorText(null);
        if (res.status === 204) return null;
        return (await res.json()) as T;
      } catch (error) {
        setErrorText(error instanceof Error ? error.message : "Failed to reach browser");
        return null;
      }
    },
    [projectId],
  );

  const fetchMeta = useCallback(async () => {
    try {
      const res = await fetch(`/api/projects/${projectId}/browser`, { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as { ports?: ActivePort[]; logs?: BrowserLog[] };
      if (data.ports) setPorts(data.ports);
      if (data.logs) setLogs(data.logs);
    } catch {
      // Ignore transient errors.
    }
  }, [projectId]);

  // Fetch active ports & console logs once when the Browser tab becomes active (no background polling).
  useEffect(() => {
    if (!active) return;
    const timer = window.setTimeout(() => void fetchMeta(), 0);
    return () => window.clearTimeout(timer);
  }, [active, fetchMeta]);

  // Stream live screencast frames + URL/title over SSE while active.
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    const source = new EventSource(`/api/projects/${projectId}/browser/stream`);

    source.addEventListener("status", (event) => {
      if (cancelled) return;
      const data = JSON.parse((event as MessageEvent<string>).data) as {
        url: string;
        title: string;
        width: number;
        height: number;
      };
      setStatus("live");
      setErrorText(null);
      setCurrentUrl(data.url);
      setTitle(data.title);
      if (data.title) notifyTitle(data.title);
      if (data.width && data.height) {
        setViewport({ width: data.width, height: data.height });
      }
    });

    source.addEventListener("frame", (event) => {
      if (cancelled) return;
      const data = JSON.parse((event as MessageEvent<string>).data) as {
        data: string;
        width: number;
        height: number;
      };
      const canvas = canvasRef.current;
      if (!canvas) return;
      const img = new window.Image();
      img.onload = () => {
        if (cancelled) return;
        if (canvas.width !== data.width || canvas.height !== data.height) {
          canvas.width = data.width;
          canvas.height = data.height;
        }
        const ctx = canvas.getContext("2d");
        ctx?.drawImage(img, 0, 0, canvas.width, canvas.height);
        setHasFrame(true);
        setStatus("live");
      };
      img.src = `data:image/jpeg;base64,${data.data}`;
    });

    source.addEventListener("closed", () => {
      if (cancelled) return;
      setStatus("closed");
      source.close();
    });

    source.onerror = () => {
      if (cancelled) return;
      setStatus("error");
      setErrorText("Disconnected from browser stream. Click Reconnect to wake Chromium.");
      source.close();
    };

    return () => {
      cancelled = true;
      source.close();
    };
  }, [projectId, active, connectSeq]);

  // Keep Chromium's viewport size synced edge-to-edge with the right-pane stage.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !active) return;
    let debounceTimer: number | undefined;
    const syncSize = () => {
      const rect = stage.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      // Preserve the pane's exact aspect ratio while keeping Chromium at least 960px wide so sites
      // don't collapse into cramped mobile layouts when the right pane is narrow.
      const scale = rect.width < 960 ? 960 / rect.width : 1;
      const w = Math.max(960, Math.min(1920, Math.round(rect.width * scale)));
      const h = Math.max(480, Math.min(1200, Math.round(rect.height * scale)));
      setDisplaySize({ width: rect.width, height: rect.height });
      window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        if (status === "live") {
          void postAction({ type: "resize", width: w, height: h });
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
  }, [active, status, postAction]);

  const toViewportCoords = (event: React.MouseEvent<HTMLElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const x = Math.round(((event.clientX - rect.left) / rect.width) * viewport.width);
    const y = Math.round(((event.clientY - rect.top) / rect.height) * viewport.height);
    return {
      x: Math.max(0, Math.min(viewport.width, x)),
      y: Math.max(0, Math.min(viewport.height, y)),
    };
  };

  const handleNavigate = (event: React.FormEvent) => {
    event.preventDefault();
    const target = urlInput.trim();
    setEditingUrl(false);
    if (!target) return;
    if (status === "closed" || status === "error") {
      setStatus("connecting");
      setErrorText(null);
      setConnectSeq((seq) => seq + 1);
    }
    setSelected(null);
    setHovered(null);
    void postAction({ type: "navigate", url: target });
  };

  const navigateToUrl = (url: string) => {
    setEditingUrl(false);
    setSelected(null);
    setHovered(null);
    if (status === "closed" || status === "error") {
      setStatus("connecting");
      setErrorText(null);
      setConnectSeq((seq) => seq + 1);
    }
    void postAction({ type: "navigate", url });
  };

  const handleMouseMove = (event: React.MouseEvent<HTMLCanvasElement>) => {
    const coords = toViewportCoords(event);
    if (!coords) return;

    if (selecting && tool === "region" && regionOriginRef.current) {
      const origin = regionOriginRef.current;
      setRegion({
        x: Math.min(origin.x, coords.x),
        y: Math.min(origin.y, coords.y),
        width: Math.abs(coords.x - origin.x),
        height: Math.abs(coords.y - origin.y),
      });
      return;
    }

    if (selecting && tool === "draw" && drawingRef.current) {
      setStrokes((prev) => {
        if (!prev.length) return [[coords]];
        const copy = [...prev];
        copy[copy.length - 1] = [...copy[copy.length - 1], coords];
        return copy;
      });
      return;
    }

    if (!selecting || tool !== "select" || selected) return;
    const now = Date.now();
    if (hoverPendingRef.current || now - lastHoverInspectRef.current < 120) return;
    lastHoverInspectRef.current = now;
    hoverPendingRef.current = true;
    void postAction<{ element: InspectedElement | null }>({ type: "inspect", ...coords })
      .then((res) => {
        if (res) setHovered(res.element);
      })
      .finally(() => {
        hoverPendingRef.current = false;
      });
  };

  const handleMouseDown = (event: React.MouseEvent<HTMLCanvasElement>) => {
    if (!selecting) return;
    const coords = toViewportCoords(event);
    if (!coords) return;
    if (tool === "region") {
      setSelected(null);
      regionOriginRef.current = coords;
      setRegion({ x: coords.x, y: coords.y, width: 0, height: 0 });
    } else if (tool === "draw") {
      setSelected(null);
      drawingRef.current = true;
      setStrokes((prev) => [...prev, [coords]]);
    }
  };

  const handleMouseUp = () => {
    if (regionOriginRef.current) {
      regionOriginRef.current = null;
      setRegion((prev) => (prev && prev.width > 8 && prev.height > 8 ? prev : null));
    }
    drawingRef.current = false;
  };

  const handleMouseClick = (event: React.MouseEvent<HTMLCanvasElement>) => {
    event.currentTarget.focus();
    const coords = toViewportCoords(event);
    if (!coords) return;

    if (selecting) {
      if (tool !== "select") return;
      void postAction<{ element: InspectedElement | null }>({ type: "inspect", ...coords }).then((res) => {
        if (res?.element) {
          setSelected(res.element);
          setHovered(null);
          setStyleEdits({});
        }
      });
      return;
    }

    const button = event.button === 2 ? "right" : event.button === 1 ? "middle" : "left";
    void postAction({ type: "click", ...coords, button, clickCount: event.detail >= 2 ? 2 : 1 });
  };

  const handleWheel = (event: React.WheelEvent<HTMLCanvasElement>) => {
    const now = Date.now();
    if (now - lastWheelRef.current < 80) return;
    lastWheelRef.current = now;
    const coords = toViewportCoords(event);
    if (!coords) return;
    void postAction({
      type: "wheel",
      ...coords,
      deltaX: Math.round(event.deltaX),
      deltaY: Math.round(event.deltaY),
    });
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLCanvasElement>) => {
    if (selecting) {
      if (event.key === "Escape") {
        setSelected(null);
        setHovered(null);
        setRegion(null);
      }
      return;
    }
    if (event.metaKey || event.ctrlKey) return;
    if (event.key.length === 1) {
      event.preventDefault();
      void postAction({ type: "text", text: event.key });
      return;
    }
    if (
      ["Enter", "Backspace", "Delete", "Tab", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"].includes(
        event.key,
      )
    ) {
      event.preventDefault();
      void postAction({ type: "key", key: event.key });
    }
  };

  const handleStyleChange = (cssProp: string, value: string) => {
    if (!selected) return;
    const next = { ...styleEdits, [cssProp]: value };
    setStyleEdits(next);
    void postAction<{ rect: ElementRect | null }>({
      type: "style",
      selector: selected.selector,
      styles: { [cssProp]: value },
    }).then((res) => {
      if (res?.rect) {
        setSelected((prev) => (prev ? { ...prev, rect: res.rect! } : prev));
      }
    });
  };

  const handleResetStyles = () => {
    if (!selected) return;
    setStyleEdits({});
    void postAction<{ rect: ElementRect | null }>({
      type: "reset-style",
      selector: selected.selector,
    }).then((res) => {
      if (res?.rect) {
        setSelected((prev) => (prev ? { ...prev, rect: res.rect! } : prev));
      }
    });
  };

  const clearInspector = () => {
    if (selected && Object.keys(styleEdits).length > 0) {
      void postAction({ type: "reset-style", selector: selected.selector });
    }
    setSelected(null);
    setHovered(null);
    setStyleEdits({});
    setRegion(null);
    setStrokes([]);
  };

  const handleSubmitInspectorPrompt = (description: string) => {
    if (!onSendChat) return;
    const lines: string[] = [];
    if (description) lines.push(description);
    else lines.push("Apply the style changes I previewed on the selected element.");

    lines.push("", `Page: ${currentUrl || "about:blank"}`);
    if (selected) {
      lines.push(
        `Selected element: \`<${selected.tagName}>\` (\`${selected.selector}\`)${selected.componentHint ? ` · component \`${selected.componentHint}\`` : ""}`,
      );
      if (selected.text) lines.push(`Text: "${selected.text}"`);
      const editEntries = Object.entries(styleEdits);
      if (editEntries.length) {
        lines.push("Requested style changes:");
        for (const [prop, val] of editEntries) {
          lines.push(`- \`${prop}: ${val}\``);
        }
      }
    } else if (region) {
      lines.push(
        `Selected viewport region: x=${region.x}, y=${region.y}, ${region.width}×${region.height} (in ${viewport.width}×${viewport.height} viewport)`,
      );
    }
    onSendChat(lines.join("\n"));
    setSelected(null);
    setRegion(null);
    setStrokes([]);
    setStyleEdits({});
  };

  const handleReconnect = () => {
    setStatus("connecting");
    setErrorText(null);
    setConnectSeq((seq) => seq + 1);
  };

  const handleStop = async () => {
    await fetch(`/api/projects/${projectId}/browser`, { method: "DELETE" }).catch(() => undefined);
    setStatus("closed");
    setHasFrame(false);
    clearInspector();
  };

  const segmented = formatSegmentedUrl(currentUrl);
  const matchedPort = segmented?.port ? ports.find((p) => p.port === segmented.port) : ports[0];
  const previewUrl = matchedPort?.previewUrl && matchedPort.previewUrl + (segmented?.port ? segmented.path : "");
  const errorCount = logs.filter((l) => l.level === "error" || l.level === "pageerror" || l.level === "network").length;
  const scaleX = viewport.width ? displaySize.width / viewport.width : 1;
  const scaleY = viewport.height ? displaySize.height / viewport.height : 1;

  return (
    <div className="flex h-full flex-col bg-background">
      <div className="flex h-11 shrink-0 items-center gap-1.5 border-b border-border/70 px-2">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Back"
          disabled={status !== "live"}
          onClick={() => void postAction({ type: "back" })}
        >
          <ArrowLeftIcon className="size-3.5" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Forward"
          disabled={status !== "live"}
          onClick={() => void postAction({ type: "forward" })}
        >
          <ArrowRightIcon className="size-3.5" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Reload"
          disabled={status !== "live"}
          onClick={() => void postAction({ type: "reload" })}
        >
          <RotateCwIcon className="size-3.5" />
        </Button>

        {/* Active ports switcher (refreshes live on open) */}
        <DropdownMenu onOpenChange={(open) => open && void fetchMeta()}>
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
              ports.map((entry) => (
                <DropdownMenuItem
                  key={entry.port}
                  onClick={() => navigateToUrl(entry.url)}
                  className="flex items-center justify-between gap-2"
                >
                  <span className="flex items-center gap-2 font-mono text-xs">
                    <span className="size-1.5 rounded-full bg-emerald-500" />
                    :{entry.port}
                  </span>
                  <span className="truncate text-[11px] text-muted-foreground">
                    {entry.process || "Live"}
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
              ref={urlInputRef}
              value={urlInput}
              onChange={(event) => setUrlInput(event.target.value)}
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
                setUrlInput(currentUrl === "about:blank" ? ports[0]?.url ?? "" : currentUrl);
                setEditingUrl(true);
              }}
              className="h-7 w-full justify-start gap-0.5 overflow-hidden bg-muted/40 font-mono font-normal text-muted-foreground"
            >
              {segmented ? (
                <>
                  <span className="shrink-0 opacity-65">{segmented.scheme}</span>
                  <span className="shrink-0 rounded bg-primary/10 px-1 py-0.5 text-primary">
                    {segmented.host}
                  </span>
                  <span className="truncate text-foreground/80">{segmented.path}</span>
                </>
              ) : (
                <span className="truncate opacity-60">
                  {ports[0] ? ports[0].url : "Enter a URL (e.g. http://localhost:3000)"}
                </span>
              )}
            </Button>
          )}
        </form>

        <Toggle
          size="sm"
          disabled={status !== "live"}
          pressed={selecting}
          onPressedChange={(next) => {
            if (!next) clearInspector();
            setSelecting(next);
          }}
          className="h-7 gap-1.5 px-2 text-xs text-muted-foreground aria-pressed:bg-primary/10 aria-pressed:text-primary"
        >
          <MousePointerClickIcon className="size-3.5" />
          {selecting ? "Selecting" : "Select"}
        </Toggle>

        {/* Overflow menu */}
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button type="button" variant="ghost" size="icon-xs" aria-label="Browser options">
                <MoreHorizontalIcon className="size-3.5" />
              </Button>
            }
          />
          <DropdownMenuContent align="end" className="w-52">
            {matchedPort && previewUrl ? (
              <DropdownMenuItem
                onClick={() => window.open(previewUrl, "_blank", "noopener,noreferrer")}
              >
                <ExternalLinkIcon className="size-3.5" />
                Open port {matchedPort.port} in new tab
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuCheckboxItem
              checked={showConsole}
              onCheckedChange={(checked) => {
                if (checked) void fetchMeta();
                setShowConsole(checked);
              }}
            >
              <TerminalIcon className="size-3.5" />
              Console
              {errorCount > 0 && <Badge variant="destructive">{errorCount}</Badge>}
            </DropdownMenuCheckboxItem>
            <DropdownMenuSeparator />
            {status === "live" ? (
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
        <Alert variant="destructive" className="rounded-none border-x-0 border-t-0 px-3 py-1.5">
          <AlertDescription className="text-xs">{errorText}</AlertDescription>
        </Alert>
      ) : null}

      {/* Edge-to-edge browser stage */}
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
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          onMouseLeave={() => {
            if (!selected) setHovered(null);
            handleMouseUp();
          }}
          onWheel={handleWheel}
          onKeyDown={handleKeyDown}
          onContextMenu={(event) => event.preventDefault()}
          aria-label={title ? `Live browser: ${title}` : "Live browser viewport"}
          className={cn(
            "size-full block outline-none",
            selecting ? "cursor-crosshair" : "cursor-default",
          )}
          style={{ display: hasFrame ? "block" : "none" }}
        />

        {hasFrame && selecting ? (
          <BrowserInspectorOverlay
            viewportWidth={viewport.width}
            viewportHeight={viewport.height}
            scaleX={scaleX}
            scaleY={scaleY}
            tool={tool}
            onToolChange={setTool}
            hovered={hovered}
            selected={selected}
            region={region}
            strokes={strokes}
            styleEdits={styleEdits}
            onStyleChange={handleStyleChange}
            onResetStyles={handleResetStyles}
            onClear={clearInspector}
            onSubmitPrompt={handleSubmitInspectorPrompt}
          />
        ) : null}

        {!hasFrame ? (
          <div className="flex max-w-sm flex-col items-center gap-2.5 px-6 text-center text-sm text-muted-foreground">
            {status === "connecting" ? (
              <>
                <Spinner className="size-5" />
                <p>Connecting to the session browser…</p>
              </>
            ) : status === "closed" ? (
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
                {ports.map((entry) => (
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

      {/* Collapsible console drawer */}
      {showConsole ? (
        <ScrollArea
          className="shrink-0 border-t bg-muted/40 font-mono text-[11px]"
          viewportProps={{ "aria-label": "Browser console", className: "max-h-40 px-3 py-2" }}
        >
          {logs.length ? (
            logs.map((entry, idx) => (
              <div
                key={`${entry.at}:${idx}`}
                className={cn(
                  "truncate py-0.5",
                  entry.level === "error" || entry.level === "pageerror" || entry.level === "network"
                    ? "text-destructive"
                    : entry.level === "warn"
                      ? "text-chart-3"
                      : "text-muted-foreground",
                )}
              >
                <span className="mr-2 uppercase opacity-60">[{entry.level}]</span>
                {entry.text}
              </div>
            ))
          ) : (
            <div className="text-muted-foreground">No console messages yet.</div>
          )}
        </ScrollArea>
      ) : null}
    </div>
  );
}
