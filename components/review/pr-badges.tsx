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

const BADGES = {
  OPEN: ['Open', 'bg-chart-2/15 text-chart-2'],
  DRAFT: ['Draft', ''],
  MERGED: ['Merged', 'bg-chart-4/15 text-chart-4'],
  CLOSED: ['Closed', ''],
} as const satisfies Record<PullState, readonly [string, string]>;

export function PrStateBadge({ state }: { state: PullState }) {
  const [Icon] = pullIcons[state];
  const [label, tone] = BADGES[state];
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

type CheckResult = { status?: string; conclusion: string | null };

export function checkOutcome({ status, conclusion }: CheckResult) {
  const value = conclusion?.toUpperCase();
  if (value === 'SUCCESS') {
    return 'passed';
  }
  if (value === 'FAILURE' || value === 'ERROR') {
    return 'failed';
  }
  if (status && status !== 'COMPLETED') {
    return 'pending';
  }
  switch (value) {
    case 'NEUTRAL':
    case 'SKIPPED':
      return 'passed';
    case 'TIMED_OUT':
    case 'CANCELLED':
    case 'ACTION_REQUIRED':
    case 'STARTUP_FAILURE':
    case 'STALE':
      return 'failed';
    default:
      return 'pending';
  }
}

export function CheckStatusIcon(check: CheckResult) {
  switch (checkOutcome(check)) {
    case 'passed':
      return (
        <CircleCheckIcon
          className="size-3.5 shrink-0 text-chart-2"
          aria-label="Checks passed"
        />
      );
    case 'failed':
      return (
        <XCircleIcon
          className="size-3.5 shrink-0 text-destructive"
          aria-label="Checks failed"
        />
      );
    case 'pending':
      return (
        <ClockIcon
          className="size-3.5 shrink-0 text-chart-3"
          aria-label="Checks pending"
        />
      );
  }
}
