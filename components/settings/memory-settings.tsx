'use client';

import { useState } from 'react';
import Link from 'next/link';

import {
  ChevronDownIcon,
  FolderGit2Icon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
} from '@/components/common/contour';
import { CommandPopoverContent } from '@/components/common/command-popover';
import { RepositoryCommand } from '@/components/common/repository-command';
import { Placeholder } from '@/components/common/states';
import { TooltipButton } from '@/components/common/tooltip-button';
import { SettingsQueryState } from '@/components/settings/settings-section';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { CommandItem } from '@/components/ui/command';
import { Field, FieldLabel } from '@/components/ui/field';
import { Popover, PopoverTrigger } from '@/components/ui/popover';
import { Textarea } from '@/components/ui/textarea';
import {
  useDeleteMemoryNote,
  useMemoryNotes,
  useSaveMemoryNote,
  useRepositories,
} from '@/hooks/use-sessions';
import {
  MEMORY_NOTE_MAX,
  type MemoryNoteView,
} from '@/lib/sessions/session-types';

const date = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  dateStyle: 'medium',
});

function NoteScope({
  notes,
  value,
  onChange,
  disabled,
}: {
  notes: MemoryNoteView[];
  value: string | null;
  onChange: (value: string | null) => void;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const repositories = useRepositories(open);
  const scopes = new Set([null, ...notes.map(note => note.repository)]);

  function choose(repository: string | null) {
    onChange(repository);
    setOpen(false);
  }

  return (
    <Field>
      <FieldLabel htmlFor="note-scope">Applies to</FieldLabel>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          id="note-scope"
          disabled={disabled}
          render={
            <Button
              type="button"
              variant="outline"
              className="justify-between"
            />
          }
        >
          <span className="truncate">{value ?? 'All sessions'}</span>
          <ChevronDownIcon className="text-muted-foreground" />
        </PopoverTrigger>
        <CommandPopoverContent align="start">
          <RepositoryCommand
            page={repositories.data}
            value={value}
            loading={repositories.isPending}
            failure={
              repositories.isError
                ? {
                    label: 'Couldn’t load repositories.',
                    retry: () => void repositories.refetch(),
                  }
                : undefined
            }
            onSelect={repo => choose(repo.fullName)}
          >
            {repos =>
              Array.from(scopes, name => {
                if (name && repos.has(name)) {
                  return null;
                }
                const label = name ?? 'All sessions';
                return (
                  <CommandItem
                    key={label}
                    value={label}
                    data-checked={value === name}
                    onSelect={() => choose(name)}
                  >
                    <span className="truncate">{label}</span>
                  </CommandItem>
                );
              })
            }
          </RepositoryCommand>
        </CommandPopoverContent>
      </Popover>
    </Field>
  );
}

function NoteForm({
  note,
  notes,
  onDone,
}: {
  note?: MemoryNoteView;
  notes: MemoryNoteView[];
  onDone: () => void;
}) {
  const { mutate: save, isPending: saving } = useSaveMemoryNote();
  const [content, setContent] = useState(note?.content ?? '');
  const [repository, setRepository] = useState(note?.repository ?? null);
  const text = content.trim();
  const unchanged =
    note && text === note.content && repository === note.repository;
  const canSave = !saving && !!text && !unchanged;

  return (
    <form
      className="flex flex-col gap-3 rounded-xl bg-muted p-4"
      onKeyDown={event => !saving && event.key === 'Escape' && onDone()}
      onSubmit={event => {
        event.preventDefault();
        if (!canSave) {
          return;
        }
        save(
          { id: note?.id, repository, content: text },
          { onSuccess: onDone },
        );
      }}
    >
      <NoteScope
        notes={notes}
        value={repository}
        onChange={setRepository}
        disabled={saving}
      />
      <Textarea
        aria-label="Note"
        autoFocus
        required
        maxLength={MEMORY_NOTE_MAX}
        rows={3}
        disabled={saving}
        value={content}
        placeholder="What should the agent remember?"
        onChange={event => setContent(event.target.value)}
        className="bg-background"
      />
      <div className="flex items-center gap-2">
        <span className="mr-auto text-xs text-muted-foreground tabular-nums">
          {content.length}/{MEMORY_NOTE_MAX}
        </span>
        <Button
          type="button"
          variant="ghost"
          disabled={saving}
          onClick={onDone}
        >
          Cancel
        </Button>
        <Button type="submit" disabled={!canSave}>
          Save note
        </Button>
      </div>
    </form>
  );
}

function NoteDetails({ note }: { note: MemoryNoteView }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1.5 text-sm wrap-anywhere">
      <span className="flex items-center gap-1.5 font-medium">
        {note.repository && (
          <FolderGit2Icon className="size-4 shrink-0 text-muted-foreground" />
        )}
        {note.repository ?? 'All sessions'}
      </span>
      <p className="whitespace-pre-wrap">{note.content}</p>
      <p className="text-xs text-muted-foreground">
        <time dateTime={note.updatedAt}>
          {date.format(new Date(note.updatedAt))}
        </time>
        {note.source && (
          <>
            {' · From '}
            <Link
              href={`/sessions/${note.source.id}`}
              className="hover:underline"
            >
              {note.source.title ?? 'a session'}
            </Link>
          </>
        )}
      </p>
    </div>
  );
}

export function MemorySettings() {
  const notes = useMemoryNotes();
  const remove = useDeleteMemoryNote();
  const [editing, setEditing] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<MemoryNoteView | null>(null);
  const closeEditor = () => setEditing(null);

  if (!notes.data) {
    return (
      <SettingsQueryState title="Couldn’t load memory notes" query={notes} />
    );
  }

  const items = notes.data;
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="flex-1 basis-56 text-sm text-pretty text-muted-foreground">
          The agent reads these notes at the start of each session. Apply a note
          to one repository or all sessions.
        </p>
        <Button
          variant="outline"
          disabled={editing !== null}
          onClick={() => setEditing('new')}
        >
          <PlusIcon />
          Add note
        </Button>
      </div>

      {editing === 'new' && <NoteForm notes={items} onDone={closeEditor} />}
      {!items.length && !editing && (
        <Placeholder
          title="No saved notes yet"
          description="Ask the agent to remember something in a session, or add a note."
          className="h-auto rounded-xl border border-dashed p-6"
        />
      )}
      <ul className="divide-y">
        {items.map(note => (
          <li key={note.id} className="py-4 first:pt-0">
            {editing === note.id ? (
              <NoteForm note={note} notes={items} onDone={closeEditor} />
            ) : (
              <div className="flex items-start gap-2">
                <NoteDetails note={note} />
                <div className="flex">
                  <TooltipButton
                    label="Edit note"
                    disabled={!!editing}
                    onClick={() => setEditing(note.id)}
                  >
                    <PencilIcon />
                  </TooltipButton>
                  <TooltipButton
                    label="Delete note"
                    disabled={!!editing}
                    onClick={() => setDeleting(note)}
                  >
                    <Trash2Icon />
                  </TooltipButton>
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>

      <AlertDialog
        open={!!deleting}
        onOpenChange={open => {
          if (!open && !remove.isPending) {
            setDeleting(null);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this note?</AlertDialogTitle>
            <AlertDialogDescription className="line-clamp-4 wrap-anywhere">
              {deleting?.content}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={remove.isPending}>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => {
                if (deleting) {
                  remove.mutate(deleting.id, {
                    onSuccess: () => setDeleting(null),
                  });
                }
              }}
            >
              Delete note
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
