"use client";

import { useState } from "react";
import Link from "next/link";
import { FolderGit2Icon, PencilIcon, PlusIcon, Trash2Icon } from "@/components/common/contour";

import { useRepositoryPages } from "@/components/common/repository-command";
import { Placeholder } from "@/components/common/states";
import { TooltipButton } from "@/components/common/tooltip-button";
import { SettingsLoadError, SettingsPage } from "@/components/settings/settings-section";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@/components/ui/item";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useMemoryMutations, useMemoryNotes, useRepositories } from "@/hooks/use-sessions";
import type { MemoryNoteView } from "@/lib/sessions/session-types";

/** Same limit as the agent's remember tool. */
const MAX = 500;
const EVERYWHERE = "__all__";

function NoteForm({ note, scopes, onDone }: { note?: MemoryNoteView; scopes: string[]; onDone: () => void }) {
  const { add, update } = useMemoryMutations();
  const repositories = useRepositories();
  const { repos, more, isFetching, isError, loadMore } = useRepositoryPages(repositories.data);
  const names = [...new Set([...scopes, ...repos.keys()])].sort();
  const [content, setContent] = useState(note?.content ?? "");
  const [scope, setScope] = useState(note?.repository ?? EVERYWHERE);
  const text = content.trim();
  const saving = add.isPending || update.isPending;
  const items = [
    { value: EVERYWHERE, label: "All sessions" },
    ...names.map((name) => ({ value: name, label: name })),
  ];

  return (
    <form
      className="flex flex-col gap-3 rounded-xl bg-muted p-4"
      onKeyDown={(event) => !saving && event.key === "Escape" && onDone()}
      onSubmit={(event) => {
        event.preventDefault();
        if (!text || saving) {
          return;
        }
        const repository = scope === EVERYWHERE ? null : scope;
        if (note) {
          update.mutate({ id: note.id, repository, content: text }, { onSuccess: onDone });
        } else {
          add.mutate({ repository, content: text }, { onSuccess: onDone });
        }
      }}
    >
      <Field>
        <FieldLabel htmlFor="note-scope">Applies to</FieldLabel>
        <Select
          disabled={saving}
          items={items}
          value={scope}
          onValueChange={(value) => value && setScope(value)}
        >
          <SelectTrigger id="note-scope" className="bg-background">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {repositories.isError || isError || more ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={saving || repositories.isFetching || isFetching}
            onClick={repositories.isError ? () => void repositories.refetch() : loadMore}
          >
            {repositories.isError || isError ? "Couldn’t load repositories. Retry" : "Load more repositories"}
          </Button>
        ) : null}
      </Field>
      <Textarea
        aria-label="Note"
        autoFocus
        required
        maxLength={MAX}
        rows={3}
        disabled={saving}
        value={content}
        placeholder="What should the agent remember?"
        onChange={(event) => setContent(event.target.value)}
        className="bg-background"
      />
      <div className="flex items-center gap-2">
        <span className="mr-auto text-xs text-muted-foreground tabular-nums">
          {content.length}/{MAX}
        </span>
        <Button type="button" variant="ghost" disabled={saving} onClick={onDone}>
          Cancel
        </Button>
        <Button
          type="submit"
          disabled={
            !text || saving || (note && text === note.content && scope === (note.repository ?? EVERYWHERE))
          }
        >
          Save note
        </Button>
      </div>
    </form>
  );
}

function NoteItem({
  note,
  onEdit,
  disabled,
}: {
  note: MemoryNoteView;
  onEdit: () => void;
  disabled: boolean;
}) {
  const { remove } = useMemoryMutations();
  const [confirming, setConfirming] = useState(false);
  const saved = new Date(note.updatedAt).toLocaleDateString("en-US", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    year: "numeric",
  });

  return (
    <Item variant="outline" className="flex-col items-stretch">
      <div className="flex items-start gap-3">
        <ItemContent>
          <ItemTitle className="text-muted-foreground">
            {note.repository ? (
              <>
                <FolderGit2Icon className="size-4" />
                {note.repository}
              </>
            ) : (
              "All sessions"
            )}
          </ItemTitle>
          <p className="text-sm break-words whitespace-pre-wrap">{note.content}</p>
          <ItemDescription>
            {saved}
            {note.source && (
              <>
                {" · from "}
                <Link href={`/sessions/${note.source.id}`} className="hover:underline">
                  {note.source.title ?? "a session"}
                </Link>
              </>
            )}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <TooltipButton label="Edit note" disabled={disabled} onClick={onEdit}>
            <PencilIcon />
          </TooltipButton>
          <TooltipButton label="Delete note" disabled={disabled} onClick={() => setConfirming(true)}>
            <Trash2Icon />
          </TooltipButton>
        </ItemActions>
      </div>
      {confirming && (
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setConfirming(false)}>
            Cancel
          </Button>
          <Button variant="destructive" disabled={remove.isPending} onClick={() => remove.mutate(note.id)}>
            Delete note
          </Button>
        </div>
      )}
    </Item>
  );
}

export function MemorySettings() {
  const notes = useMemoryNotes();
  const [editing, setEditing] = useState<string | null>(null);
  const scopes = notes.data?.flatMap((note) => (note.repository ? [note.repository] : [])) ?? [];

  return (
    <SettingsPage title="Memory">
      <div className="flex items-start justify-between gap-4">
        <p className="max-w-prose text-sm text-pretty text-muted-foreground">
          The agent reads these notes at the start of each session, and checks notes about code before relying
          on them. Scope a note to one repository or use it everywhere.
        </p>
        <Button
          variant="outline"
          disabled={!notes.data || editing !== null}
          onClick={() => setEditing("new")}
        >
          <PlusIcon />
          Add note
        </Button>
      </div>

      {editing === "new" && <NoteForm scopes={scopes} onDone={() => setEditing(null)} />}

      {notes.isPending ? (
        <Skeleton className="h-24 w-full rounded-xl" />
      ) : !notes.data ? (
        <SettingsLoadError title="Couldn’t load memory notes" query={notes} />
      ) : notes.data.length ? (
        <ItemGroup className="gap-3">
          {notes.data.map((note) =>
            editing === note.id ? (
              <NoteForm key={note.id} note={note} scopes={scopes} onDone={() => setEditing(null)} />
            ) : (
              <NoteItem
                key={note.id}
                note={note}
                disabled={editing !== null}
                onEdit={() => setEditing(note.id)}
              />
            ),
          )}
        </ItemGroup>
      ) : (
        editing === null && (
          <Placeholder
            title="No saved notes yet"
            description="Ask the agent to remember something in a session, or add a note."
            className="h-auto rounded-xl border border-dashed p-6"
          />
        )
      )}
    </SettingsPage>
  );
}
