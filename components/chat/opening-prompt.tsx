"use client";

import { atom } from "jotai";
import { PaperclipIcon } from "@/components/common/contour";
import { WorkingDots } from "@/components/common/glyphs";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Message, MessageContent } from "@/components/ui/message";

export type PromptPreview = { text: string; filenames: string[] };

// Keep the same bubble across navigation until the server streams the saved messages.
export const openingPromptAtom = atom<(PromptPreview & { projectId: string }) | null>(null);

export function OpeningPrompt({ prompt, uploading }: { prompt: PromptPreview; uploading?: boolean }) {
  return (
    <div className="mx-auto w-full max-w-177 px-4 pt-4 pb-10">
      <Message align="end" className="pt-5">
        <MessageContent className="gap-1.5 py-2">
          {prompt.filenames.map((filename, index) => (
            <span key={index} className="flex max-w-full items-center gap-2 self-end text-muted-foreground">
              <PaperclipIcon className="size-4 shrink-0" />
              <span className="truncate">{filename}</span>
            </span>
          ))}
          {prompt.text && (
            <Bubble variant="muted">
              <BubbleContent>{prompt.text}</BubbleContent>
            </Bubble>
          )}
        </MessageContent>
      </Message>
      <div role="status" className="flex items-center gap-2 pt-5 text-sm text-muted-foreground">
        <WorkingDots className="text-primary" />
        {uploading ? "Uploading attachments…" : "Starting session…"}
      </div>
    </div>
  );
}
