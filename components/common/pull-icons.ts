import type { ComponentType } from 'react';

import {
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
} from '@/components/common/contour';
import type { PullState } from '@/lib/github/pull-state';

export const pullIcons = {
  OPEN: [GitPullRequestIcon, 'text-chart-2'],
  DRAFT: [GitPullRequestDraftIcon, 'text-muted-foreground'],
  MERGED: [GitMergeIcon, 'text-chart-4'],
  CLOSED: [GitPullRequestClosedIcon, 'text-destructive'],
} as const satisfies Record<
  PullState,
  readonly [ComponentType<{ className?: string }>, string]
>;
