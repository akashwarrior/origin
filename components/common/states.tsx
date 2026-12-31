import type { ComponentType, ReactNode } from 'react';

import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';

export function Placeholder({
  icon: Icon,
  title,
  description,
  children,
  className,
}: {
  icon?: ComponentType;
  title?: string;
  description: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <Empty className={cn('h-full', className)}>
      <EmptyHeader>
        {Icon && (
          <EmptyMedia variant="icon">
            <Icon />
          </EmptyMedia>
        )}
        {title && <EmptyTitle>{title}</EmptyTitle>}
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
      {children != null && <EmptyContent>{children}</EmptyContent>}
    </Empty>
  );
}

export function Loading({
  description,
  className,
}: {
  description: string;
  className?: string;
}) {
  return (
    <Empty className={cn('h-full', className)}>
      <EmptyHeader>
        <EmptyMedia>
          <Spinner className="size-5" />
        </EmptyMedia>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

export function LoadingLines({
  count = 4,
  className,
}: {
  count?: number;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-col gap-2 p-4', className)}>
      {Array.from({ length: count }, (_, index) => (
        <Skeleton
          key={index}
          className="h-4"
          style={{ width: `${80 - index * 12}%` }}
        />
      ))}
    </div>
  );
}
