import type { ChatFilePart } from "@/lib/assets";
import type { ProjectChatMessage } from "./protocol";

type Parts = { parts: Array<{ type: string; text?: string }> };

export function getMessageText(message: Parts) {
  return message.parts.reduce(
    (text, part) => (part.type === "text" ? `${text}${text ? "\n\n" : ""}${part.text}` : text),
    "",
  );
}

export function getMessageFiles(message: Pick<ProjectChatMessage, "parts">) {
  return message.parts.filter((part): part is ChatFilePart => part.type === "file");
}
