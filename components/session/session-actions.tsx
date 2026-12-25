"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { toast } from "sonner";

import { discardDrafts } from "@/components/session/file-drafts";
import { CheckIcon, PlayIcon, PowerIcon, XIcon } from "@/components/common/contour";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { useDeleteSession, useMachineAction, useUpdateSession } from "@/hooks/use-sessions";
import type { SessionSummary } from "@/lib/sessions/session-types";
import { cn } from "@/lib/utils";

/**
 * Stop or resume, by the session's state: stopping ends what its agents are doing and shuts its
 * machine down; resuming starts the machine again. Null while neither applies (no machine yet).
 */
export function useSessionPower(session: Pick<SessionSummary, "id" | "status" | "machineState">) {
  const machine = useMachineAction(session.id);
  const run = async (action: "stop" | "resume") => {
    const id = toast.loading(action === "stop" ? "Stopping the session…" : "Starting the machine…");
    try {
      await machine.mutateAsync(action);
      toast.success(action === "stop" ? "Session stopped" : "Session resumed", { id });
    } catch {
      toast.dismiss(id);
    }
  };
  if (
    session.status === "working" ||
    session.status === "queued" ||
    session.machineState === "RUNNING" ||
    session.machineState === "BOOTING"
  ) {
    return { label: "Stop session", Icon: PowerIcon, run: () => run("stop") };
  }
  if (session.machineState === "SLEEPING" || session.machineState === "FAILED") {
    return { label: "Resume session", Icon: PlayIcon, run: () => run("resume") };
  }
  return null;
}

/** Renames a session in place: Enter, the check or leaving the field saves; Escape or the cross cancels. */
export function SessionTitleInput({
  session,
  onDone,
  className,
}: {
  session: { id: string; title: string };
  onDone: () => void;
  className?: string;
}) {
  const update = useUpdateSession(session.id);
  const [draft, setDraft] = useState(session.title);
  const finished = useRef(false);
  const finish = (save: boolean) => {
    if (finished.current) return;
    finished.current = true;
    onDone();
    const title = draft.trim();
    if (!save || !title || title === session.title) return;
    // A failed rename is shown by the query client; the old title comes back.
    void update.mutateAsync({ title }).catch(() => undefined);
  };
  // The buttons act on click; keeping focus in the field stops its blur from saving first.
  const keepFocus = (event: React.MouseEvent) => event.preventDefault();
  return (
    <InputGroup className={cn("max-w-80", className)}>
      <InputGroupInput
        autoFocus
        value={draft}
        aria-label="Session title"
        maxLength={120}
        onChange={(event) => setDraft(event.target.value)}
        onFocus={(event) => event.currentTarget.select()}
        onBlur={() => finish(true)}
        onKeyDown={(event) => {
          if (event.key === "Enter") finish(true);
          if (event.key === "Escape") finish(false);
        }}
      />
      <InputGroupAddon align="inline-end" className="gap-0.5">
        <InputGroupButton
          size="icon-xs"
          aria-label="Save name"
          onMouseDown={keepFocus}
          onClick={() => finish(true)}
        >
          <CheckIcon />
        </InputGroupButton>
        <InputGroupButton
          size="icon-xs"
          aria-label="Keep the current name"
          onMouseDown={keepFocus}
          onClick={() => finish(false)}
        >
          <XIcon />
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  );
}

export function DeleteSessionDialog({
  sessionId,
  open,
  onOpenChange,
  onDeleted,
}: {
  sessionId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleted?: () => void;
}) {
  const remove = useDeleteSession();
  const client = useQueryClient();
  return (
    <AlertDialog open={open} onOpenChange={(next) => !remove.isPending && onOpenChange(next)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this session?</AlertDialogTitle>
          <AlertDialogDescription>
            The conversation and the machine, including anything in /workspace that was not pushed, are
            deleted. Pull requests on GitHub stay open.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel variant="outline" disabled={remove.isPending}>
            Cancel
          </AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={remove.isPending}
            onClick={async () => {
              // A failure is shown by the query client.
              await remove.mutateAsync(sessionId).then(
                () => {
                  discardDrafts(client, sessionId);
                  onOpenChange(false);
                  onDeleted?.();
                },
                () => undefined,
              );
            }}
          >
            {remove.isPending ? "Deleting…" : "Delete"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
