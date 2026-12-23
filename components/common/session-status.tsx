import { ClockIcon, CircleAlertIcon, SquareIcon } from "@/components/common/contour";
import { pullIcons } from "@/components/common/pull-icons";
import {
  DoneDots,
  FailedDots,
  NotStartedDots,
  SleepingDots,
  WaitingDots,
  WorkingDots,
} from "@/components/common/glyphs";
import type { SessionStatus } from "@/lib/sessions/session-types";
import { cn } from "@/lib/utils";

const states = {
  new: [NotStartedDots, "text-muted-foreground", "Not started"],
  working: [WorkingDots, "text-primary", "Working"],
  queued: [ClockIcon, "text-muted-foreground", "Queued"],
  awaiting: [WaitingDots, "text-chart-3", "Needs your input"],
  completed: [DoneDots, "text-chart-2", "Completed"],
  sleeping: [SleepingDots, "text-muted-foreground", "Sleeping"],
  failed: [FailedDots, "text-destructive", "Failed"],
  stopped: [SquareIcon, "text-muted-foreground scale-75 fill-current", "Stopped"],
  "pr-attention": [CircleAlertIcon, "text-destructive", "PR needs attention"],
  "pr-open": [...pullIcons.OPEN, "PR open"],
  "pr-draft": [...pullIcons.DRAFT, "Draft PR"],
  "pr-merged": [...pullIcons.MERGED, "PR merged"],
  "pr-closed": [...pullIcons.CLOSED, "PR closed"],
} as const satisfies Record<SessionStatus, readonly [React.ElementType, string, string]>;

export function sessionStatusLabel(status: SessionStatus) {
  return states[status][2];
}

export function SessionStatusIcon({ status, className }: { status: SessionStatus; className?: string }) {
  const [Icon, tone, label] = states[status];
  return (
    <span role="img" aria-label={label} className={cn("grid size-4 shrink-0 place-items-center", className)}>
      <Icon className={cn("size-4", tone)} />
    </span>
  );
}
