'use client';

import {
  CircleCheckIcon,
  ClockIcon,
  XCircleIcon,
} from '@/components/common/contour';
import { pullIcons } from '@/components/common/pull-icons';
import { Badge } from '@/components/ui/badge';
import type { PullState } from '@/lib/github/pull-state';
import { cn } from '@/lib/utils';

export function PrStatusIcon({ state }: { state: PullState }) {
  const [Icon, tone] = pullIcons[state];
  return <Icon className={cn('size-4 shrink-0', tone)} />;
}

const badges = {
  OPEN: ['Open', 'bg-chart-2/15 text-chart-2'],
  DRAFT: ['Draft', ''],
  MERGED: ['Merged', 'bg-chart-4/15 text-chart-4'],
  CLOSED: ['Closed', ''],
} as const satisfies Record<PullState, readonly [string, string]>;

export function PrStateBadge({ state }: { state: PullState }) {
  const [Icon] = pullIcons[state];
  const [label, tone] = badges[state];
  return (
    <Badge
      variant={state === 'CLOSED' ? 'destructive' : 'secondary'}
      className={cn('gap-1', tone)}
    >
      <Icon className="size-3.5" />
      {label}
    </Badge>
  );
}

export function CheckStatusIcon({
  status,
  conclusion,
}: {
  status?: string;
  conclusion: string | null;
}) {
  const value = (conclusion ?? '').toUpperCase();
  if (
    status &&
    status !== 'COMPLETED' &&
    value !== 'SUCCESS' &&
    value !== 'FAILURE' &&
    value !== 'ERROR'
  ) {
    return (
      <ClockIcon
        className="size-3.5 shrink-0 text-chart-3"
        aria-label="Checks pending"
      />
    );
  }
  if (value === 'SUCCESS' || value === 'NEUTRAL' || value === 'SKIPPED') {
    return (
      <CircleCheckIcon
        className="size-3.5 shrink-0 text-chart-2"
        aria-label="Checks passed"
      />
    );
  }
  if (
    value === 'FAILURE' ||
    value === 'ERROR' ||
    value === 'TIMED_OUT' ||
    value === 'CANCELLED' ||
    value === 'ACTION_REQUIRED' ||
    value === 'STARTUP_FAILURE' ||
    value === 'STALE'
  ) {
    return (
      <XCircleIcon
        className="size-3.5 shrink-0 text-destructive"
        aria-label="Checks failed"
      />
    );
  }
  return (
    <ClockIcon
      className="size-3.5 shrink-0 text-chart-3"
      aria-label="Checks pending"
    />
  );
}
