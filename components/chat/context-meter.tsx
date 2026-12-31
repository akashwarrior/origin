'use client';

import { useRef, useState } from 'react';

import { DEFAULT_COMPACT_AT, MODEL_CONTEXT_WINDOW } from '@/ai/context/budget';
import type { DataPart } from '@/ai/message/data-part';
import { CompactAtDialog } from '@/components/chat/compact-at-dialog';
import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { BRAND } from '@/lib/brand';
import { cn } from '@/lib/utils';

type ContextUsage = DataPart['context-usage'];
type Composition = NonNullable<ContextUsage['composition']>;

/** The parts of the context, in the order they're sent, each with its colour. */
const PARTS: Array<{
  key: keyof Composition;
  label: string;
  className: string;
}> = [
  {
    key: 'system',
    label: 'System prompt',
    className: 'bg-muted-foreground/60',
  },
  { key: 'tools', label: 'Tools', className: 'bg-chart-1' },
  { key: 'memory', label: 'Memory', className: 'bg-chart-2' },
  { key: 'guidance', label: 'Repository guidance', className: 'bg-chart-3' },
  { key: 'session', label: 'Session', className: 'bg-chart-4' },
  { key: 'conversation', label: 'Conversation', className: 'bg-chart-5' },
];

/** Where this session compacts, and how to change it (Settings holds the default). */
type CompactionControl = {
  /** This session's threshold, or null when it follows the default. */
  value: number | null;
  defaultValue: number;
  /** Saves this session's threshold; null follows the default again. */
  onChange: (value: number | null) => void;
  onSaveAsDefault: (value: number) => void;
};

function formatTokens(tokens: number) {
  if (tokens < 1000) {
    return String(tokens);
  }
  if (tokens < 1_000_000) {
    const value = tokens / 1000;
    return `${value < 100 ? value.toFixed(1).replace(/\.0$/, '') : Math.round(value)}k`;
  }
  return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
}

const toPercent = (value: number) =>
  `${Math.max(0, Math.min(100, value * 100))}%`;

/** One bar, split into the parts of the context. */
function ContextBar({
  segments,
}: {
  segments: Array<{ key: string; share: number; className: string }>;
}) {
  const placed = segments.reduce<
    Array<(typeof segments)[number] & { start: number }>
  >(
    (list, segment) => [
      ...list,
      {
        ...segment,
        start: (list.at(-1)?.start ?? 0) + (list.at(-1)?.share ?? 0),
      },
    ],
    [],
  );
  const start = placed.reduce((total, segment) => total + segment.share, 0);
  return (
    <div
      aria-hidden="true"
      className="relative h-1.5 w-full overflow-hidden rounded-full"
    >
      {placed.map(segment => (
        <span
          key={segment.key}
          style={{
            insetInlineStart: toPercent(segment.start),
            width: `calc(${toPercent(segment.share)} - 2px)`,
          }}
          className={cn(
            'absolute inset-y-0 transition-all duration-300 ease-out motion-reduce:transition-none',
            segment.className,
          )}
        />
      ))}
      <span
        style={{ insetInlineStart: toPercent(start) }}
        className="absolute inset-y-0 end-0 bg-muted transition-all duration-300 ease-out motion-reduce:transition-none forced-colors:border"
      />
    </div>
  );
}

/**
 * How full the agent's context is, against the size at which this session compacts. The popover
 * breaks it down by what fills it and edits "Compact at".
 */
export function ContextMeter({
  usage,
  compaction,
}: {
  usage?: ContextUsage;
  compaction?: CompactionControl;
}) {
  const popupRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  // A step with no provider usage carries only the server's estimate: no reading until the first real step.
  const used = usage?.breakdown ? usage.used : undefined;
  const contextWindow = usage?.window ?? MODEL_CONTEXT_WINDOW;
  // The context never grows past the compaction threshold, so that's the scale: the session's current
  // setting when known (a change applies from the next run), else what the run reported.
  const limit = compaction
    ? (compaction.value ?? compaction.defaultValue)
    : (usage?.limit ?? DEFAULT_COMPACT_AT);
  const share = used !== undefined && limit > 0 ? Math.min(1, used / limit) : 0;
  const circumference = 2 * Math.PI * 7;
  const tone =
    share >= 0.95
      ? 'text-destructive'
      : share >= 0.8
        ? 'text-chart-3'
        : 'text-foreground/70';
  const composition = usage?.composition;
  const rows = composition
    ? PARTS.map(part => ({ ...part, tokens: composition[part.key] })).filter(
        row => row.tokens > 0,
      )
    : [];
  const segments =
    used !== undefined && rows.length
      ? rows.map(row => ({
          key: row.key,
          share: Math.min(1, row.tokens / limit),
          className: row.className,
        }))
      : [{ key: 'used', share, className: 'bg-chart-5' }];
  const threshold = (
    <span className="tabular-nums">
      <span className="font-medium text-foreground">{formatTokens(limit)}</span>
      <span className="text-muted-foreground">
        {' '}
        / {formatTokens(contextWindow)}
      </span>
    </span>
  );

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          openOnHover
          delay={300}
          render={
            <Button
              type="button"
              size={used === undefined ? 'icon-xs' : 'xs'}
              variant="ghost"
              className={cn(
                'font-normal text-muted-foreground tabular-nums',
                used === undefined ? '-mr-1' : '-mr-2',
              )}
              aria-label={
                used !== undefined
                  ? `${Math.round(share * 100)}% of the way to compacting`
                  : 'Context usage'
              }
            />
          }
        >
          <svg
            viewBox="0 0 18 18"
            aria-hidden="true"
            className={cn(
              'size-4 -rotate-90',
              used !== undefined && '-translate-y-[0.5px]',
              tone,
            )}
          >
            <circle
              cx="9"
              cy="9"
              r="7"
              fill="none"
              strokeWidth="2"
              className="stroke-foreground/15"
            />
            {share >= 0.01 && (
              <circle
                cx="9"
                cy="9"
                r="7"
                fill="none"
                strokeWidth="2"
                strokeDasharray={circumference}
                strokeDashoffset={circumference * (1 - share)}
                className="stroke-current transition-all duration-300 ease-out motion-reduce:transition-none"
              />
            )}
          </svg>
          {used !== undefined && (
            <span aria-hidden="true">{Math.round(share * 100)}%</span>
          )}
        </PopoverTrigger>
        <PopoverContent
          ref={popupRef}
          initialFocus={popupRef}
          side="top"
          align="end"
          sideOffset={8}
          className="w-80"
        >
          <div className="flex flex-col gap-2.5 p-0.5 text-sm">
            <div className="flex items-baseline justify-between gap-3">
              <span className="font-medium">Context</span>
              <span className="shrink-0 tabular-nums text-muted-foreground">
                {used !== undefined
                  ? `${formatTokens(used)} / ${formatTokens(limit)} used (${Math.round(share * 100)}%)`
                  : `— / ${formatTokens(limit)}`}
              </span>
            </div>
            <ContextBar segments={segments} />
            {rows.length > 0 ? (
              <table className="w-full border-separate border-spacing-0 tabular-nums">
                <caption className="sr-only">
                  What fills the context, in tokens
                </caption>
                <tbody>
                  {rows.map(row => (
                    <tr key={row.key}>
                      <th scope="row" className="py-0.5 text-start font-normal">
                        <span className="flex min-w-0 items-center gap-2">
                          <span
                            aria-hidden="true"
                            className={cn(
                              'size-2 shrink-0 rounded-full',
                              row.className,
                            )}
                          />
                          <span className="truncate">{row.label}</span>
                        </span>
                      </th>
                      <td className="py-0.5 ps-3 text-end text-muted-foreground">
                        {formatTokens(row.tokens)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="text-xs text-muted-foreground">
                The breakdown appears after the agent&apos;s first step.
              </p>
            )}
            {compaction ? (
              <Button
                type="button"
                variant="outline"
                className="mt-1 h-auto w-full justify-between px-3 py-2 font-normal"
                onClick={() => {
                  setOpen(false);
                  setEditing(true);
                }}
              >
                <span>Compact at</span>
                {threshold}
              </Button>
            ) : (
              <div className="mt-1 flex items-center justify-between gap-3 rounded-lg border px-3 py-2">
                <span>Compact at</span>
                {threshold}
              </div>
            )}
            {share >= 0.8 && (
              <p className="text-xs text-muted-foreground">
                {BRAND.name} summarizes earlier work when the context reaches{' '}
                {formatTokens(limit)} tokens.
              </p>
            )}
          </div>
        </PopoverContent>
      </Popover>

      {compaction && (
        <CompactAtDialog
          open={editing}
          onOpenChange={setEditing}
          value={compaction.value ?? compaction.defaultValue}
          defaultValue={compaction.defaultValue}
          scope={{
            kind: 'session',
            onSaveAsDefault: compaction.onSaveAsDefault,
          }}
          onSave={compaction.onChange}
        />
      )}
    </>
  );
}
