"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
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
import {
  CloudMachinePicker,
  useMachineChoice,
} from "@/components/home/machine-picker";
import {
  RepositoryPicker,
  type RepositoryChoice,
} from "@/components/home/repository-picker";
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
import { useUser } from "@/components/shell/app-shell";
import { SidebarOpenToggle } from "@/components/shell/sidebar-toggle";
import { ScrollArea } from "@/components/ui/scroll-area";
import { TooltipButton } from "@/components/common/tooltip-button";
import { useCreateSession, useDeleteSession } from "@/hooks/use-sessions";
import {
  CHAT_ATTACHMENT_ACCEPT,
  MAX_CHAT_ATTACHMENT_SIZE,
  MAX_CHAT_ATTACHMENTS,
  MAX_CHAT_ATTACHMENTS_SIZE,
} from "@/lib/assets";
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
            <path
              key={turn}
              transform={`rotate(${turn})`}
              d={strand(i / (LINES - 1))}
            />
          ))}
        </g>
      ))}
    </svg>
  );
}

/** The home page (Silk): the woven signature mark, greeting, and composer that starts a session. */
export function HomeComposer() {
  const router = useRouter();
  const user = useUser();
  const [machine, setMachine] = useMachineChoice();
  const [repository, setRepository] = useState<RepositoryChoice>(null);
  const create = useCreateSession();
  const remove = useDeleteSession();
  const [sending, setSending] = useState(false);
  const firstName = user.name.trim().split(/\s+/)[0] || user.name;

  /**
   * Attachments belong to a session, and there is none until this is sent: the composer holds the
   * files, and sending creates the session, uploads them to it and hands it the first message with
   * them. A failure deletes the half-made session; the rejection tells the composer to restore the text.
   */
  const submit = async ({ text: raw, files }: PromptMessage) => {
    const text = raw.trim();
    if ((!text && !files.length) || sending) return;
    if (
      files.reduce((sum, entry) => sum + entry.size, 0) >
      MAX_CHAT_ATTACHMENTS_SIZE
    ) {
      toast.error(
        `Attachments can add up to ${MAX_CHAT_ATTACHMENTS_SIZE / (1024 * 1024)} MB`,
      );
      throw new Error("Attachments too large");
    }
    setSending(true);
    try {
      const session = await create.mutateAsync({
        machine,
        repository: repository ?? undefined,
      });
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
      router.push(`/sessions/${session.id}`);
    } finally {
      setSending(false);
    }
  };

  return (
    <ScrollArea
      className="min-h-0 flex-1"
      viewportProps={{ className: "flex flex-col" }}
    >
      <SidebarOpenToggle className="absolute top-3 left-3 z-10" />

      <div className="m-auto flex w-full max-w-180 flex-col gap-8 px-6 py-20">
        <div className="flex flex-col items-center gap-4 text-center">
          <Signature className="size-17 transition-transform duration-300 ease-out" />
          <h1 className="text-4xl font-normal tracking-tight text-balance">
            What’s next, {firstName}?
          </h1>
        </div>

        <div className="flex flex-col gap-3">
          <PromptInput
            icons={homeIcons}
            onSubmit={submit}
            status={sending ? "submitted" : "ready"}
            accept={CHAT_ATTACHMENT_ACCEPT}
            maxFiles={MAX_CHAT_ATTACHMENTS}
            maxFileSize={MAX_CHAT_ATTACHMENT_SIZE}
            maxLength={8000}
            draftKey={`home:${user.id}`}
            globalDrop
          >
            <PromptInputBody className="gap-2 rounded-3xl p-3 shadow-md transition-[border-color,box-shadow] focus-within:border-ring/50 focus-within:ring-3 focus-within:ring-ring/10">
              <PromptInputAttachments />

              <PromptInputTextarea
                className="min-h-22"
                placeholder={`Give ${BRAND.name} a task…`}
              />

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
            <CloudMachinePicker
              machine={machine}
              onMachineChange={setMachine}
              align="start"
            />
          </div>
        </div>
      </div>
    </ScrollArea>
  );
}
