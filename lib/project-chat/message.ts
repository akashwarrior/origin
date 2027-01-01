import type { ChatFilePart } from '@/lib/assets';
import type { ProjectChatMessage } from './protocol';

interface Parts {
  parts: Array<{ type: string; text?: string }>;
}

export function chatSubmission(messages: ProjectChatMessage[]) {
  const last = messages.at(-1);
  if (last?.role !== 'assistant') {
    return { messages };
  }
  const step = last.parts.findLastIndex(part => part.type === 'step-start');
  const answers = last.parts
    .slice(step + 1)
    .flatMap(part =>
      part.type === 'tool-requestUserInput' && part.state === 'output-available'
        ? [{ toolCallId: part.toolCallId, output: part.output }]
        : [],
    );
  return { messageId: last.id, answers };
}

export function getMessageText(message: Parts) {
  return message.parts
    .filter(part => part.type === 'text')
    .map(part => part.text)
    .join('\n\n');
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
