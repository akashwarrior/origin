import type { ComponentType } from 'react';

import { SquareIcon } from '@/components/common/contour';
import { pullIcons } from '@/components/common/pull-icons';
import {
  DoneDots,
  FailedDots,
  IdleDots,
  QueuedDots,
  WaitingDots,
  WorkingDots,
} from '@/components/common/glyphs';
import type { SessionStatus } from '@/generated/prisma/enums';
import type { SessionSummary } from '@/lib/sessions/session-types';
import { cn } from '@/lib/utils';

const states = {
  NEW: [IdleDots, 'text-sidebar-foreground', 'Not started'],
  RUNNING: [WorkingDots, 'text-primary', 'Working'],
  QUEUED: [QueuedDots, 'text-sidebar-foreground', 'Queued'],
  AWAITING_INPUT: [WaitingDots, 'text-chart-3', 'Needs your input'],
  COMPLETED: [DoneDots, 'text-chart-2', 'Completed'],
  FAILED: [FailedDots, 'text-destructive', 'Failed'],
  PR_OPEN: [...pullIcons.OPEN, 'PR open'],
  PR_DRAFT: [...pullIcons.DRAFT, 'Draft PR'],
  PR_MERGED: [...pullIcons.MERGED, 'PR merged'],
  PR_CLOSED: [...pullIcons.CLOSED, 'PR closed'],
  STOPPED: [
    SquareIcon,
    'text-muted-foreground scale-75 fill-current',
    'Stopped',
  ],
} as const satisfies Record<
  SessionStatus,
  readonly [ComponentType<{ className?: string }>, string, string]
>;

export function sessionStatusLabel(status: SessionStatus) {
  return states[status][2];
}

export const machineLabels = {
  RUNNING: 'running',
  BOOTING: 'starting',
  STOPPING: 'stopping',
  MISSING: 'missing',
  FAILED: 'failed',
  NONE: 'not started',
  SLEEPING: 'asleep',
} satisfies Record<SessionSummary['machineState'], string>;

export function SessionStatusIcon({
  status,
  unread,
}: {
  status: SessionStatus;
  unread?: boolean;
}) {
  const [Icon, tone, label] = states[status];
  return (
    <span
      role="img"
      aria-label={label}
      className="grid size-4 shrink-0 place-items-center"
    >
      <Icon
        className={cn(
          'size-4',
          status === 'COMPLETED' && !unread ? 'text-muted-foreground' : tone,
        )}
      />
    </span>
  );
}
