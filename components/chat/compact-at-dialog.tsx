'use client';

import { useState } from 'react';

import {
  isValidCompactAt,
  MAX_COMPACT_AT,
  MIN_COMPACT_AT,
} from '@/ai/context/budget';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from '@/components/ui/field';
import { Input } from '@/components/ui/input';

const grouped = new Intl.NumberFormat('en-US').format;

type CompactAtScope =
  | { kind: 'session'; onSaveAsDefault: (value: number) => void }
  | { kind: 'default' };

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
  defaultValue: number;
  scope: CompactAtScope;
  onSave: (value: number | null) => void;
}) {
  const [draft, setDraft] = useState<string>();
  const digits = draft ?? String(value);
  const parsed = Number(digits);
  const valid = isValidCompactAt(parsed);
  const error =
    digits && !valid
      ? `Use a number from ${grouped(MIN_COMPACT_AT)} to ${grouped(MAX_COMPACT_AT)}.`
      : undefined;
  function changeOpen(next: boolean) {
    if (!next) {
      setDraft(undefined);
    }
    onOpenChange(next);
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent className="sm:max-w-md">
        <form
          className="flex flex-col gap-4"
          onSubmit={event => {
            event.preventDefault();
            event.stopPropagation();
            if (!valid) {
              return;
            }
            onSave(parsed);
            changeOpen(false);
          }}
        >
          <DialogHeader>
            <DialogTitle>
              Compact at (
              {scope.kind === 'session' ? 'this session' : 'default'})
            </DialogTitle>
            <DialogDescription>
              {scope.kind === 'session'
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
              value={digits ? grouped(parsed) : ''}
              aria-invalid={Boolean(error) || undefined}
              onChange={event => {
                const next = event.target.value.replace(/\D/g, '').slice(0, 8);
                setDraft(next);
              }}
            />
            {error ? (
              <FieldError>{error}</FieldError>
            ) : (
              <FieldDescription>
                {scope.kind === 'session' ? 'Default' : 'Built-in default'} is{' '}
                {grouped(defaultValue)}, up to {grouped(MAX_COMPACT_AT)} tokens.
                Earlier is cheaper per step; later keeps more detail.
              </FieldDescription>
            )}
          </Field>
          <DialogFooter className="gap-2 sm:justify-between">
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                onSave(null);
                changeOpen(false);
              }}
            >
              Reset to default
            </Button>
            <div className="flex flex-col-reverse gap-2 sm:flex-row">
              <Button
                type="button"
                variant="ghost"
                onClick={() => changeOpen(false)}
              >
                Cancel
              </Button>
              {scope.kind === 'session' && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={!valid}
                  onClick={() => {
                    scope.onSaveAsDefault(parsed);
                    changeOpen(false);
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
