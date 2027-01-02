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

// Accept a direct instruction only. Quoted examples and a later qualification cannot grant access.
export function requestsPullRequest(text: string) {
  const request = text
    .replace(
      /```[^]*?(?:```|$)|`[^`\n]*`|^\s*>.*$|“[^”]*”|"[^"]*"|(?<!\w)'[^'\n]*'(?!\w)/gm,
      ' ',
    )
    .trim();
  const last = request
    .split(/[.!?;\n]+/)
    .map(line => line.trim())
    .filter(Boolean)
    .at(-1);
  if (
    !last ||
    /\b(?:don['’]?t|never|not|avoid|stop|wait|hold|instead|cancel|unless|if|maybe|should|explain|whether|before|later|only|or|unsure|pause|skip|except|refrain|example|phrase|instruction|actually|scratch|withdraw|postpone|defer)\b/i.test(
      last,
    )
  ) {
    return false;
  }
  const action = last
    .replace(
      /^(?:fix|implement|add|change|test|run|refactor|commit|finish|resolve|address|build|write|remove)\b.+?(?:\band\b|,|\bthen\b)\s+/i,
      '',
    )
    .replace(/^then\s+/i, '');
  if (request.endsWith('?') && !/^(?:can|could|would) you\b/i.test(action)) {
    return false;
  }
  const direct = action.replace(
    /^(?:(?:can|could|would) you\s+)?(?:please\s+)?/i,
    '',
  );
  return /^(?:open|create|raise|make|submit|send|publish|file|draft|update)\s+(?:(?:a|the|my|this|our|new|draft|existing)\s+){0,3}(?:pr|pull request)(?:\s+(?:for|with|against|explaining|describing|without changing|without modifying|to)\s+.+)?$/i.test(
    direct,
  );
}

export function getMessageFiles(message: Pick<ProjectChatMessage, 'parts'>) {
  return message.parts.filter(
    (part): part is ChatFilePart => part.type === 'file',
  );
}
