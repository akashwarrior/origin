"use client";

import { useSetAtom } from "jotai";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import {
  ArrowUpIcon,
  FileTextIcon,
  MicIcon,
  PaperclipIcon,
  PlusIcon,
  RefreshCwIcon,
  SquareIcon,
  XIcon,
} from "@/components/common/contour";
import { OpeningPrompt, openingPromptAtom, type PromptPreview } from "@/components/chat/opening-prompt";
import { CloudMachinePicker, useMachineChoice } from "@/components/home/machine-picker";
import { RepositoryPicker, type RepositoryChoice } from "@/components/home/repository-picker";
import { PromptInputDictation } from "@/components/prompt-input/prompt-controls";
import {
  PromptInput,
  PromptInputActions,
  PromptInputAttachments,
  PromptInputBody,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputTools,
  usePromptInput,
  type PromptMessage,
} from "@/components/prompt-input/prompt-input";
import { PageHeader, useUser } from "@/components/shell/app-shell";
import { SidebarOpenToggle } from "@/components/shell/sidebar-toggle";
import { ScrollArea } from "@/components/ui/scroll-area";
import { TooltipButton } from "@/components/common/tooltip-button";
import { useCreateSession, useDeleteSession } from "@/hooks/use-sessions";
import { MAX_CHAT_ATTACHMENT_SIZE, MAX_CHAT_ATTACHMENTS } from "@/lib/assets";
import { BRAND } from "@/lib/brand";
import { uploadProjectAsset } from "@/lib/projects/uploads.client";
import { leaveFirstPrompt } from "@/lib/sessions/first-prompt";
import { cn, errorMessage } from "@/lib/utils";

const homeIcons = {
  ArrowUpIcon,
  FileTextIcon,
  MicIcon,
  PaperclipIcon,
  PlusIcon,
  RefreshCwIcon,
  SquareIcon,
  XIcon,
};

function AttachButton() {
  const { openFileDialog, disabled } = usePromptInput("AttachButton");

  return (
    <TooltipButton
      label="Attach files"
      size="icon"
      disabled={disabled}
      onClick={openFileDialog}
      className="rounded-full"
    >
      <PaperclipIcon />
    </TooltipButton>
  );
}

const LINES = 14;

/** A quarter of the clover, from its square opening out to the lobe, widening as `t` goes 0 → 1. */
function strand(t: number) {
  const r = 10 + 14 * t;
  return `M0 -${r} C${6 + 3 * t} -${10 + 28 * t} ${10 + 22 * t} -${11 + 21 * t} ${10 + 22 * t} -${7 + 9 * t} Q${10 + 22 * t} -${3 + 3 * t} ${r} 0`;
}

/** The brand clover drawn as a fan of fine strands, above the home greeting. */
function Signature({ className }: { className?: string }) {
  return (
    <svg
      viewBox="-35 -35 70 70"
      aria-hidden="true"
      strokeLinecap="round"
      className={cn("fill-none stroke-primary stroke-1", className)}
    >
      {Array.from({ length: LINES }, (_, i) => (
        <g key={i} transform={`rotate(${(1 - i / (LINES - 1)) * 22.75})`}>
          {[0, 90, 180, 270].map((turn) => (
            <path key={turn} transform={`rotate(${turn})`} d={strand(i / (LINES - 1))} />
          ))}
        </g>
      ))}
    </svg>
  );
}

export function HomeComposer() {
  const router = useRouter();
  const user = useUser();
  const [machine, setMachine] = useMachineChoice();
  const [repository, setRepository] = useState<RepositoryChoice>(null);
  const create = useCreateSession();
  const remove = useDeleteSession();
  const [pending, setPending] = useState<PromptPreview | null>(null);
  const setOpeningPrompt = useSetAtom(openingPromptAtom);
  const [navigating, navigate] = useTransition();
  const busy = pending !== null || navigating;
  const firstName = user.name.trim().split(/\s+/)[0] || user.name;

  // Text starts with the session. Attachments need a session ID before they can be uploaded.
  const submit = async ({ text, files }: PromptMessage) => {
    const preview = { text, filenames: files.map(({ file }) => file.name) };
    setPending(preview);
    // Load the chat code while the server persists the prompt and queues the run.
    void import("@/components/session/session-view").catch(() => {});
    try {
      const session = await create.mutateAsync({
        machine,
        prompt: files.length ? undefined : text,
        repository: repository ?? undefined,
      });
      if (files.length) {
        try {
          const uploaded = await Promise.all(
            files.map((entry) => uploadProjectAsset(session.id, entry.file)),
          );
          leaveFirstPrompt(session.id, { text, files: uploaded });
        } catch (error) {
          remove.mutate(session.id);
          toast.error(errorMessage(error, "Could not upload the attachments"));
          throw error;
        }
      }
      setOpeningPrompt({ ...preview, projectId: session.id });
      navigate(() => {
        router.push(`/sessions/${session.id}`);
        setPending(null);
      });
    } catch (error) {
      setPending(null);
      throw error;
    }
  };

  return (
    <ScrollArea className="min-h-0 flex-1" viewportProps={{ className: "flex flex-col" }}>
      {pending ? (
        <>
          <PageHeader />
          <OpeningPrompt
            prompt={pending}
            uploading={pending.filenames.length > 0 && create.isSuccess && !navigating}
          />
        </>
      ) : (
        <SidebarOpenToggle className="absolute top-3 left-3 z-10" />
      )}

      <div className={cn("m-auto flex w-full max-w-180 flex-col gap-8 px-6 py-20", busy && "hidden")}>
        <div className="flex flex-col items-center gap-4 text-center">
          <Signature className="size-17 transition-transform duration-300 ease-out" />
          <h1 className="text-4xl font-normal tracking-tight text-balance">What’s next, {firstName}?</h1>
        </div>

        <div className="flex flex-col gap-3">
          <PromptInput
            icons={homeIcons}
            onSubmit={submit}
            disabled={busy}
            status={busy ? "submitted" : "ready"}
            maxFiles={MAX_CHAT_ATTACHMENTS}
            maxFileSize={MAX_CHAT_ATTACHMENT_SIZE}
            maxLength={8000}
            draftKey={`home:${user.id}`}
            globalDrop
          >
            <PromptInputBody className="gap-2 rounded-3xl p-3 shadow-md transition-[border-color,box-shadow] focus-within:border-ring/50 focus-within:ring-3 focus-within:ring-ring/10">
              <PromptInputAttachments />

              <PromptInputTextarea className="min-h-22" placeholder={`Give ${BRAND.name} a task…`} />

              <PromptInputTools className="gap-1">
                <AttachButton />
              </PromptInputTools>

              <PromptInputActions>
                <PromptInputDictation />
                <PromptInputSubmit />
              </PromptInputActions>
            </PromptInputBody>
          </PromptInput>

          <div className="flex min-w-0 items-center gap-1 px-3 text-muted-foreground">
            <RepositoryPicker value={repository} onChange={setRepository} />
            <CloudMachinePicker machine={machine} onMachineChange={setMachine} align="start" />
          </div>
        </div>
      </div>
    </ScrollArea>
  );
}
