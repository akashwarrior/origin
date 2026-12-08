import type { ChatFilePart } from "@/lib/assets";
import type { ProjectChatMessage } from "./protocol";

type Parts = { parts: Array<{ type: string; text?: string }> };

/** The transcript the chat shows of a reply: no reasoning, and only the text after its last tool call. */
export function visibleAssistantParts<T extends ProjectChatMessage["parts"][number]>(parts: T[]) {
  const stepStart = parts.findLastIndex(part => part.type === "step-start");
  const lastTool = parts.findLastIndex(part => part.type.startsWith("tool-") || part.type === "dynamic-tool");
  // Older messages have no step markers and can include an answer after the last tool.
  const finalStepUsedTools = stepStart >= 0 && lastTool > stepStart;
  const textAfter = Math.max(stepStart, lastTool);
  return parts.filter((part, index) =>
    part.type !== "reasoning" && part.type !== "reasoning-file" &&
    (part.type !== "text" || (!finalStepUsedTools && index > textAfter)),
  );
}

export function isImageMediaType(mediaType: string) {
  return mediaType === "image" || mediaType.startsWith("image/");
}

export function getMessageText(message: Parts) {
  return message.parts.reduce(
    (text, part) =>
      part.type === "text"
        ? `${text}${text ? "\n\n" : ""}${part.text}`
        : text,
    "",
  );
}

export function getMessageFiles(message: Pick<ProjectChatMessage, "parts">) {
  return message.parts.filter(
    (part): part is ChatFilePart => part.type === "file",
  );
}
