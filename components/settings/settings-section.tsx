'use client';

import type { ReactNode } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';

import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import {
  FieldContent,
  FieldDescription,
  FieldLabel,
  FieldTitle,
} from '@/components/ui/field';

export function SettingsQueryState({
  title,
  query,
}: {
  title: string;
  query: Pick<UseQueryResult, 'isPending' | 'isFetching' | 'refetch'>;
}) {
  if (query.isPending) {
    return <Skeleton className="h-24 w-full rounded-lg" />;
  }
  return (
    <SettingsRow title={title}>
      <Button
        variant="outline"
        disabled={query.isFetching}
        onClick={() => void query.refetch()}
      >
        Retry
      </Button>
    </SettingsRow>
  );
}

export function SettingsGroup({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section>
      <h2 className="mb-2 font-semibold tracking-tight">{title}</h2>
      <div className="flex flex-col divide-y">{children}</div>
    </section>
  );
}

export function SettingsRow({
  title,
  description,
  htmlFor,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  htmlFor?: string;
  children?: ReactNode;
}) {
  return (
    <div
      className={cn(
        'flex items-center gap-3 py-4',
        !htmlFor && '@max-md/settings:flex-col @max-md/settings:items-start',
      )}
    >
      <FieldContent className="min-w-0">
        {htmlFor ? (
          <FieldLabel htmlFor={htmlFor}>{title}</FieldLabel>
        ) : (
          <FieldTitle className="w-full min-w-0">{title}</FieldTitle>
        )}
        {description && <FieldDescription>{description}</FieldDescription>}
      </FieldContent>
      {children && (
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {children}
        </div>
      )}
    </div>
  );
}

export function SettingsProfile({
  media,
  title,
  description,
  children,
}: {
  media: ReactNode;
  title: ReactNode;
  description: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3.5 border-b pb-6">
      {media}
      <div className="flex min-w-0 flex-1 basis-40 flex-col gap-0.5">
        <strong className="truncate text-base font-semibold tracking-tight">
          {title}
        </strong>
        <span className="text-sm wrap-anywhere text-muted-foreground">
          {description}
        </span>
      </div>
      {children}
    </div>
  );
}
