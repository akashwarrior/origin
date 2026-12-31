import type { ChatFilePart } from '@/lib/assets';
import type { ProjectChatMessage } from './protocol';

type Parts = { parts: Array<{ type: string; text?: string }> };

export function getMessageText(message: Parts) {
  return message.parts.reduce(
    (text, part) =>
      part.type === 'text' ? `${text}${text ? '\n\n' : ''}${part.text}` : text,
    '',
  );
}

// Only the user's own request can make publishing available. The agent still checks
// intent, including any corrections, before calling the tool.
export function requestsPullRequest(text: string) {
  const action =
    /\b(open|create|raise|make|submit|send|publish|file|draft|update)\s+(?:(?:a|the|my|this|our|new|draft|existing)\s+){0,2}(pr|pull request)\b/i;
  const indirect =
    /\b(don['’]?t|not|never|avoid|without|should|how (do|can|to)|why|explain|whether)\b/i;
  const request = text.replace(/```[^]*?```|`[^`\n]*`|^>.*$/gm, '');
  return request
    .split(/[.!?;\n]/)
    .some(sentence => action.test(sentence) && !indirect.test(sentence));
}

export function getMessageFiles(message: Pick<ProjectChatMessage, 'parts'>) {
  return message.parts.filter(
    (part): part is ChatFilePart => part.type === 'file',
  );
}
