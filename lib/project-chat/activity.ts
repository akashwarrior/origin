import type { DataPart, PublishedPullRequest } from '@/ai/message/data-part';
import { parsePullRequestInput } from '../github/pull-request-review.ts';
import type { ProjectChatMessage } from './protocol';

export type ChatPart = ProjectChatMessage['parts'][number];
export type ActivityMarker = Extract<ChatPart, { type: 'data-activity' }>;

function isBrowserPreview(part: ChatPart) {
  return part.type === 'tool-browser' && part.input?.action === 'preview';
}

/** Questions and preview chips stay visible outside the work disclosure. */
function isWorkPart(part: ChatPart) {
  return (
    (part.type.startsWith('tool-') &&
      part.type !== 'tool-requestUserInput' &&
      !isBrowserPreview(part)) ||
    part.type === 'dynamic-tool' ||
    part.type === 'data-context-compaction' ||
    part.type === 'steering-message' ||
    (part.type === 'reasoning' && part.text.trim().length > 0)
  );
}

/** What the conversation shows between a run's steps: its text, questions, preview chips and files. */
function isShownPart(part: ChatPart) {
  return (
    (part.type === 'text' && part.text.trim().length > 0) ||
    part.type === 'tool-requestUserInput' ||
    part.type === 'file' ||
    isBrowserPreview(part)
  );
}

export type RunSteps = DataPart['steps'] & {
  type: 'work';
  parts: ChatPart[] | null;
};

type Segment =
  | { type: 'run'; part: ActivityMarker }
  | RunSteps
  | { type: 'part' | 'data'; part: ChatPart };

function* runs(parts: ChatPart[]) {
  let start = 0;
  for (let index = 1; index < parts.length; index++) {
    if (parts[index].type === 'data-activity') {
      yield parts.slice(start, index);
      start = index;
    }
  }
  yield start ? parts.slice(start) : parts;
}

function getRunParts(parts: ChatPart[], runId: string) {
  const start = parts.findIndex(
    part => part.type === 'data-activity' && part.data.runId === runId,
  );
  if (start < 0) {
    return [];
  }
  let end = start + 1;
  while (end < parts.length && parts[end].type !== 'data-activity') {
    end++;
  }
  return parts.slice(start, end);
}

function segmentParts(parts: ChatPart[]) {
  const segments: Segment[] = [];
  for (const run of runs(parts)) {
    const marker = run[0];
    const runId = marker?.type === 'data-activity' ? marker.data.runId : '';
    const lastWork = run.findLastIndex(isWorkPart);
    let toolInStep = false;
    const steps: ChatPart[] = [];
    const work: RunSteps = { type: 'work', runId, parts: steps, count: 0 };
    for (const [index, part] of run.entries()) {
      if (part.type === 'step-start') {
        toolInStep = false;
      }
      // Text before more work or in a tool step belongs in the activity disclosure.
      const narration =
        part.type === 'text' &&
        part.text.trim() &&
        (index < lastWork || toolInStep);
      if (isWorkPart(part) || narration) {
        if (!steps.length) {
          segments.push(work);
        }
        work.count = steps.push(part);
        toolInStep ||= 'toolCallId' in part;
        const pull = publishedPull(part);
        if (pull) {
          (work.pullRequests ??= []).push(pull);
        }
      } else if (part.type === 'data-activity') {
        segments.push({ type: 'run', part });
      } else if (part.type === 'data-steps') {
        segments.push({ type: 'work', ...part.data, parts: null });
      } else if (isShownPart(part)) {
        segments.push({ type: 'part', part });
      } else if (part.type.startsWith('data-') || part.type === 'step-start') {
        segments.push({ type: 'data', part });
      }
    }
  }
  return segments;
}

export function publishedPull(part: ChatPart) {
  if (
    part.type !== 'tool-openPullRequest' ||
    part.state !== 'output-available'
  ) {
    return null;
  }
  const output = part.output;
  if (output.status !== 'opened' && output.status !== 'updated') {
    return null;
  }
  const ref = parsePullRequestInput(output.url);
  if (!ref || ref.number !== output.number) {
    return null;
  }
  const title = part.input.title.trim() || `${ref.owner}/${ref.repo}`;
  return { ...ref, title, status: output.status, state: output.state };
}

/** Only the last successful publication in this turn can own the sidebar icon. */
export function lastPublishedPull(parts: ChatPart[], runId: string) {
  const run = getRunParts(parts, runId);
  for (let index = run.length - 1; index >= 0; index--) {
    const part = run[index];
    const pull =
      part.type === 'data-steps'
        ? part.data.pullRequests?.at(-1)
        : publishedPull(part);
    if (pull) {
      return pull;
    }
  }
  return null;
}

function pullKey(pull: PublishedPullRequest) {
  return `${pull.owner}/${pull.repo}#${pull.number}`.toLowerCase();
}

/** Workspace shortcuts come from chat, including collapsed steps. */
export function chatPulls(messages: ProjectChatMessage[]) {
  const pulls = new Map<string, PublishedPullRequest>();
  function add(pull: PublishedPullRequest) {
    const key = pullKey(pull);
    pulls.delete(key);
    pulls.set(key, pull);
  }
  for (const message of messages) {
    if (message.role !== 'assistant') {
      continue;
    }
    for (const part of message.parts) {
      if (part.type === 'data-steps') {
        for (const pull of part.data.pullRequests ?? []) {
          add(pull);
        }
      } else {
        const pull = publishedPull(part);
        if (pull) {
          add(pull);
        }
      }
    }
  }
  return Array.from(pulls.values()).reverse();
}

/** Everything a failed run did and said, in order, to show behind its "Failed after" line. */
export function failedRunActivity(parts: ChatPart[], runId: string) {
  return getRunParts(parts, runId).filter(
    part => isWorkPart(part) || isShownPart(part),
  );
}

// Single steps render inline. Longer runs load their steps on demand.
export function splitReply(parts: ChatPart[]) {
  const activityByRun = new Map<string, ChatPart[]>();
  const summary = segmentParts(parts).map((segment): ChatPart => {
    if (segment.type !== 'work') {
      return segment.part;
    }
    const { runId, count, pullRequests, parts } = segment;
    if (parts) {
      activityByRun.set(runId, parts);
      if (parts.length === 1) {
        return parts[0];
      }
    }
    return { type: 'data-steps', data: { runId, count, pullRequests } };
  });
  return { summary, activityByRun };
}

export type ConversationSegment =
  Segment | { type: 'pull-request'; runId: string; pull: PublishedPullRequest };

/** Keep the tool history intact. Show the latest version of each published PR below its run's reply. */
export function conversationSegments(parts: ChatPart[]): ConversationSegment[] {
  const result: ConversationSegment[] = [];
  const published = new Map<string, PublishedPullRequest>();
  let runId = '';
  function finishRun() {
    for (const pull of published.values()) {
      result.push({ type: 'pull-request', runId, pull });
    }
    published.clear();
  }
  for (const segment of segmentParts(parts)) {
    if (segment.type === 'run') {
      finishRun();
      runId = segment.part.data.runId;
    } else if (segment.type === 'work' && segment.pullRequests) {
      for (const pull of segment.pullRequests) {
        published.set(pullKey(pull), pull);
      }
      // A single completed step normally renders directly in the thread. The PR button replaces it.
      if (segment.count === 1) {
        continue;
      }
    }
    result.push(segment);
  }
  finishRun();
  return result;
}
