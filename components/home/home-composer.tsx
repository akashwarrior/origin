'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';

import {
  ArrowUpIcon,
  FileTextIcon,
  MicIcon,
  PaperclipIcon,
  PlusIcon,
  RefreshCwIcon,
  SquareIcon,
  XIcon,
} from '@/components/common/contour';
import { TooltipButton } from '@/components/common/tooltip-button';
import { PromptInputDictation } from '@/components/prompt-input/prompt-controls';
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
} from '@/components/prompt-input/prompt-input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { SidebarTrigger } from '@/components/ui/sidebar';
import {
  useCreateAgentSession,
  useDeleteAgentSession,
} from '@/hooks/use-sessions';
import { MAX_CHAT_ATTACHMENT_SIZE, MAX_CHAT_ATTACHMENTS } from '@/lib/assets';
import type { SignedInUser } from '@/lib/auth';
import { BRAND } from '@/lib/brand';
import { uploadProjectAsset } from '@/lib/projects/uploads.client';
import { leaveFirstPrompt } from '@/lib/sessions/first-prompt';
import { errorMessage } from '@/lib/utils';

import { CloudMachinePicker, useMachineChoice } from './machine-picker';
import { RepositoryPicker, type RepositoryChoice } from './repository-picker';

const HOME_ICONS = {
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
  const { openFileDialog, disabled } = usePromptInput('AttachButton');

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

const STRAND_COUNT = 14;

// Each strand draws one quarter of the clover, rotated to form the other lobes.
const strands = Array.from({ length: STRAND_COUNT }, (_, index) => {
  const t = index / (STRAND_COUNT - 1);
  const radius = 10 + 14 * t;
  const width = 10 + 22 * t;
  return {
    rotation: (1 - t) * 22.75,
    path: `M0 -${radius} C${6 + 3 * t} -${10 + 28 * t} ${width} -${11 + 21 * t} ${width} -${7 + 9 * t} Q${width} -${3 + 3 * t} ${radius} 0`,
  };
});

const signature = (
  <svg
    viewBox="-35 -35 70 70"
    aria-hidden="true"
    strokeLinecap="round"
    className="size-17 fill-none stroke-primary stroke-1"
  >
    {strands.map(({ rotation, path }) => (
      <g key={rotation} transform={`rotate(${rotation})`}>
        {[0, 90, 180, 270].map(turn => (
          <path key={turn} transform={`rotate(${turn})`} d={path} />
        ))}
      </g>
    ))}
  </svg>
);

export function HomeComposer({
  user,
}: {
  user: Pick<SignedInUser, 'id' | 'name'>;
}) {
  const router = useRouter();
  const [machine, setMachine] = useMachineChoice();
  const [repository, setRepository] = useState<RepositoryChoice>();
  const create = useCreateAgentSession();
  const remove = useDeleteAgentSession();
  const [opening, setOpening] = useState(false);
  const busy = create.isPending || opening;
  const firstName = user.name.trim().split(/\s+/, 1)[0];

  async function submit([{ text, files }]: PromptMessage[]) {
    // Attachments need a session ID. Text-only prompts can start in the create request.
    const { id } = await create.mutateAsync({
      machine,
      repository,
      prompt: files.length ? undefined : text,
    });
    setOpening(true);
    if (files.length) {
      try {
        const uploaded = await Promise.all(
          files.map(({ file }) => uploadProjectAsset(id, file)),
        );
        leaveFirstPrompt(id, { text, files: uploaded });
      } catch (error) {
        setOpening(false);
        remove.mutate(id);
        toast.error(errorMessage(error, 'Could not upload the attachments'));
        throw error;
      }
    }
    router.push(`/sessions/${id}`);
  }

  return (
    <ScrollArea
      className="min-h-0 flex-1"
      viewportProps={{ className: 'flex flex-col' }}
    >
      <SidebarTrigger collapsedOnly className="absolute top-3 left-3 z-10" />

      <div className="m-auto flex w-full max-w-180 flex-col gap-8 px-6 py-20">
        <div className="flex flex-col items-center gap-4 text-center">
          {signature}
          <h1 className="text-4xl font-normal tracking-tight text-balance">
            What’s next, {firstName}?
          </h1>
        </div>

        <div className="flex flex-col gap-3">
          <PromptInput
            key={user.id}
            icons={HOME_ICONS}
            onSubmit={submit}
            disabled={busy}
            status={busy ? 'submitted' : 'ready'}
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
