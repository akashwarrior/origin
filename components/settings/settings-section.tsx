"use client";

import type { ReactNode } from "react";

import { Field, FieldContent, FieldDescription, FieldLabel, FieldTitle } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

/** A Settings page: its title and its groups. */
export function SettingsPage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <article className="flex flex-col gap-8">
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      {children}
    </article>
  );
}

/** Related settings under a heading, divided by hairlines. */
export function SettingsGroup({
  title,
  description,
  action,
  className,
  children,
}: {
  title?: string;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <section className={cn("flex flex-col", className)}>
      {(title || description || action) && (
        <div className="mb-2 flex items-start justify-between gap-4">
          <div className="flex flex-col gap-1">
            {title && <h2 className="font-semibold tracking-tight">{title}</h2>}
            {description && <p className="text-sm text-pretty text-muted-foreground">{description}</p>}
          </div>
          {action}
        </div>
      )}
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

/** An on/off setting; its title labels the switch. */
export function SettingsSwitch({
  id,
  title,
  description,
  checked,
  onCheckedChange,
  disabled,
}: {
  id: string;
  title: string;
  description?: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <SettingsRow title={title} description={description} htmlFor={id}>
      <Switch id={id} checked={checked} onCheckedChange={onCheckedChange} disabled={disabled} />
    </SettingsRow>
  );
}

/** The person or account a page is about: avatar, name and detail, and an action. */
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
