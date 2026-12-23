import {
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
} from "@/components/common/contour";
import type { PullState } from "@/generated/prisma/enums";

export const pullIcons = {
  OPEN: [GitPullRequestIcon, "text-chart-2"],
  DRAFT: [GitPullRequestDraftIcon, "text-muted-foreground"],
  MERGED: [GitMergeIcon, "text-chart-4"],
  CLOSED: [GitPullRequestClosedIcon, "text-destructive"],
} as const satisfies Record<PullState, readonly [React.ElementType, string]>;
