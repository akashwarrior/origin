"use client";

import { useState } from "react";

import {
  isValidCompactAt,
  MAX_COMPACT_AT,
  MIN_COMPACT_AT,
} from "@/ai/context/budget";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";

const grouped = (value: number) => value.toLocaleString("en-US");

type CompactAtScope =
  /** A session's own threshold: it can also become the user's default. */
  | { kind: "session"; onSaveAsDefault: (value: number) => void }
  /** The user's default for sessions without their own. */
  | { kind: "default" };

/**
 * Edits a "Compact at" threshold: the context size at which the agent summarizes earlier work.
 * `onSave(null)` resets it (a session follows the user's default; the default goes back to built-in).
 */
export function CompactAtDialog({
  open,
  onOpenChange,
  value,
  defaultValue,
  scope,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  value: number;
  /** What resetting falls back to. */
  defaultValue: number;
  scope: CompactAtScope;
  onSave: (value: number | null) => void;
}) {
  const [draft, setDraft] = useState(grouped(value));
  // Starts from the current value each time it opens.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setDraft(grouped(value));
  }

  const digits = draft.replace(/\D/g, "");
  const parsed = digits ? Number(digits) : NaN;
  const valid = isValidCompactAt(parsed);
  const error =
    digits && !valid
      ? `Use a number from ${grouped(MIN_COMPACT_AT)} to ${grouped(MAX_COMPACT_AT)}.`
      : undefined;
  const close = () => onOpenChange(false);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!valid) return;
            onSave(parsed);
            close();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              Compact at (
              {scope.kind === "session" ? "this session" : "default"})
            </DialogTitle>
            <DialogDescription>
              {scope.kind === "session"
                ? "Applies to this session only, from the agent's next run."
                : "Applies to every session that doesn't set its own."}
            </DialogDescription>
          </DialogHeader>
          <Field data-invalid={Boolean(error) || undefined}>
            <FieldLabel htmlFor="compact-at">Tokens</FieldLabel>
            <Input
              id="compact-at"
              className="rounded-lg"
              inputMode="numeric"
              autoComplete="off"
              autoFocus
              value={draft}
              aria-invalid={Boolean(error) || undefined}
              // Keeps the thousands separators as the number is typed.
              onChange={(event) => {
                const next = event.target.value.replace(/\D/g, "").slice(0, 8);
                setDraft(next ? grouped(Number(next)) : "");
              }}
            />
            {error ? (
              <FieldError>{error}</FieldError>
            ) : (
              <FieldDescription>
                {scope.kind === "session" ? "Default" : "Built-in default"} is{" "}
                {grouped(defaultValue)}, up to {grouped(MAX_COMPACT_AT)}{" "}
                tokens. Earlier is cheaper per step; later keeps more detail.
              </FieldDescription>
            )}
          </Field>
          <DialogFooter className="gap-2 sm:justify-between">
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                onSave(null);
                close();
              }}
            >
              Reset to default
            </Button>
            <div className="flex flex-col-reverse gap-2 sm:flex-row">
              <Button type="button" variant="ghost" onClick={close}>
                Cancel
              </Button>
              {scope.kind === "session" && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={!valid}
                  onClick={() => {
                    scope.onSaveAsDefault(parsed);
                    close();
                  }}
                >
                  Save as my default
                </Button>
              )}
              <Button type="submit" disabled={!valid}>
                Save
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
