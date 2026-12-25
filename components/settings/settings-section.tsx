"use client";

import type { ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { Field, FieldContent, FieldDescription, FieldLabel, FieldTitle } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";

export function SettingsPage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <article className="flex flex-col gap-8">
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      {children}
    </article>
  );
}

export function SettingsLoadError({
  title,
  query,
}: {
  title: string;
  query: Pick<UseQueryResult, "isFetching" | "refetch">;
}) {
  return (
    <SettingsRow title={title}>
      <Button variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>
        Retry
      </Button>
    </SettingsRow>
  );
}

export function SettingsGroup({
  title,
  description,
  children,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col">
      <div className="mb-2 flex flex-col gap-1">
        <h2 className="font-semibold tracking-tight">{title}</h2>
        {description && <p className="text-sm text-pretty text-muted-foreground">{description}</p>}
      </div>
      <div className="flex flex-col divide-y">{children}</div>
    </section>
  );
}

/**
 * One setting: what it is on the left, its control on the right (below, on narrow screens).
 * `htmlFor` names the control the title labels, when there is one.
 */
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
    <Field orientation="horizontal" className="min-h-16 py-4 max-sm:flex-col max-sm:items-stretch">
      <FieldContent className="min-w-0">
        {htmlFor ? (
          <FieldLabel htmlFor={htmlFor}>{title}</FieldLabel>
        ) : (
          <FieldTitle className="w-full min-w-0">{title}</FieldTitle>
        )}
        {description && <FieldDescription>{description}</FieldDescription>}
      </FieldContent>
      {children && <div className="flex shrink-0 flex-wrap items-center gap-2">{children}</div>}
    </Field>
  );
}

export function SettingsSwitch({
  id,
  title,
  description,
  checked,
  onCheckedChange,
}: {
  id: string;
  title: string;
  description?: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <SettingsRow title={title} description={description} htmlFor={id}>
      <Switch id={id} checked={checked} onCheckedChange={onCheckedChange} />
    </SettingsRow>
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
    <div className="flex items-center gap-4 border-b pb-6">
      {media}
      <div className="flex min-w-0 flex-1 flex-col">
        <strong className="truncate text-base font-semibold tracking-tight">{title}</strong>
        <span className="truncate text-sm text-muted-foreground">{description}</span>
      </div>
      {children}
    </div>
  );
}
