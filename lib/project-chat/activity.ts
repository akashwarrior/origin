import type { PublishedPullRequest } from '@/ai/message/data-part';
import {
  parsePullRequestInput,
  pullRequestPath,
} from '@/lib/github/pull-request-review';
import type { ProjectChatMessage } from './protocol';

export type ChatPart = ProjectChatMessage['parts'][number];
export type ActivityMarker = Extract<ChatPart, { type: 'data-activity' }>;
type StepsPlaceholder = Extract<ChatPart, { type: 'data-steps' }>;

function isBrowserPreview(part: ChatPart) {
  return part.type === 'tool-browser' && part.input?.action === 'preview';
}

/**
 * A run's step: thinking, a tool call (subagents started included), a compaction, a self-check or a
 * report. Steps show inside a "Working" disclosure. Questions to the user and browser preview chips
 * show in the conversation itself, not buried among the steps.
 */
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

/**
 * A reply as the chat lays it out: each run starts with its marker, then all its steps in one
 * "Working" disclosure, then what it shows (its reply, questions, preview chips). A group's parts are
 * all here while the run is live; a saved reply carries a placeholder for a group of several (`lazy`),
 * whose steps load when it is opened.
 */
export type Segment =
  | { type: 'run'; activity: ActivityMarker['data'] }
  | {
      type: 'work';
      runId: string;
      group: number;
      parts: ChatPart[];
      count: number;
      lazy: boolean;
      pullRequests?: PublishedPullRequest[];
    }
  | { type: 'part'; part: ChatPart }
  /** Kept with the reply but not shown (the context reading, step markers): it doesn't break a group. */
  | { type: 'data'; part: ChatPart };

/**
 * Text in a step that also calls a tool (other than a question to the user) is narration, and so is
 * text the run kept working after (a reply a later one replaces): both are steps too.
 */
function narration(parts: ChatPart[]) {
  const narrated = new Set<number>();
  let start = 0;
  const close = (end: number) => {
    const step = parts.slice(start, end);
    if (
      !step.some(
        part =>
          (part.type.startsWith('tool-') || part.type === 'dynamic-tool') &&
          isWorkPart(part),
      )
    ) {
      return;
    }
    step.forEach(
      (part, offset) => part.type === 'text' && narrated.add(start + offset),
    );
  };
  let texts: number[] = [];
  parts.forEach((part, index) => {
    if (part.type === 'data-activity') {
      texts = [];
    } else if (part.type === 'text') {
      texts.push(index);
    } else if (isWorkPart(part)) {
      texts.splice(0).forEach(text => narrated.add(text));
    }
  });
  parts.forEach((part, index) => {
    if (part.type !== 'step-start' && part.type !== 'data-activity') {
      return;
    }
    close(index);
    start = index;
  });
  close(parts.length);
  return narrated;
}

function segmentParts(parts: ChatPart[]): Segment[] {
  const narrated = narration(parts);
  const segments: Segment[] = [];
  let runId = '';
  let groups = 0;
  let open: Extract<Segment, { type: 'work' }> | null = null;
  for (const [index, part] of parts.entries()) {
    if (part.type === 'data-activity') {
      segments.push({ type: 'run', activity: part.data });
      runId = part.data.runId;
      groups = 0;
      open = null;
    } else if (part.type === 'data-steps') {
      open = null;
      segments.push({ type: 'work', ...part.data, parts: [], lazy: true });
      groups = part.data.group + 1;
    } else if (
      isWorkPart(part) ||
      (narrated.has(index) &&
        part.type === 'text' &&
        part.text.trim().length > 0)
    ) {
      if (!open) {
        segments.push(
          (open = {
            type: 'work',
            runId,
            group: groups++,
            parts: [],
            count: 0,
            lazy: false,
          }),
        );
      }
      open.parts.push(part);
      open.count += 1;
      const pull = publishedPull(part);
      if (pull) {
        (open.pullRequests ??= []).push(pull);
      }
    } else if (isShownPart(part)) {
      segments.push({ type: 'part', part });
    } else if (part.type.startsWith('data-') || part.type === 'step-start') {
      segments.push({ type: 'data', part });
    }
  }
  return segments;
}

/** A run's own parts: from its marker to the next one. */
function getRunParts(parts: ChatPart[], runId: string) {
  const start = parts.findIndex(
    part => part.type === 'data-activity' && part.data.runId === runId,
  );
  if (start < 0) {
    return [];
  }
  const next = parts.findIndex(
    (part, index) => index > start && part.type === 'data-activity',
  );
  return parts.slice(start, next < 0 ? undefined : next);
}

export function publishedPull(part: ChatPart) {
  if (
    part.type !== 'tool-openPullRequest' ||
    part.state !== 'output-available'
  ) {
    return null;
  }
  const output = part.output;
  if (output?.status !== 'opened' && output?.status !== 'updated') {
    return null;
  }
  const ref =
    typeof output.url === 'string' && parsePullRequestInput(output.url);
  if (!ref || ref.number !== output.number) {
    return null;
  }
  const title =
    (typeof part.input?.title === 'string' && part.input.title.trim()) ||
    `${ref.owner}/${ref.repo}`;
  return { ...ref, title, status: output.status, state: output.state };
}

/** Only the last successful publication in this turn can own the sidebar icon. */
export function lastPublishedPull(parts: ChatPart[], runId: string) {
  for (const part of getRunParts(parts, runId).reverse()) {
    const pull = publishedPull(part);
    if (pull) {
      return pull;
    }
  }
  return null;
}

/** Workspace shortcuts come from chat, including collapsed step groups. */
export function chatPulls(messages: ProjectChatMessage[]) {
  const pulls = new Map<string, PublishedPullRequest>();
  function add(pull: PublishedPullRequest) {
    const key = pullRequestPath(pull).toLowerCase();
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

/** A run's step groups, in order, as the chat numbers them. */
export function workGroups(parts: ChatPart[], runId: string) {
  return segmentParts(getRunParts(parts, runId)).flatMap(segment =>
    segment.type === 'work' ? [segment.parts] : [],
  );
}

export function stepCount(parts: ChatPart[], runId: string) {
  return workGroups(parts, runId).flat().length;
}

/** Everything a failed run did and said, in order, to show behind its "Failed after" line. */
export function failedRunActivity(parts: ChatPart[], runId: string) {
  return segmentParts(getRunParts(parts, runId)).flatMap(segment =>
    segment.type === 'work'
      ? segment.parts
      : segment.type === 'part'
        ? [segment.part]
        : [],
  );
}

/**
 * The parts of a saved reply the chat loads: every run marker and everything shown, a group of one
 * step as that step, and a placeholder for a group of several, whose steps load when it is opened.
 */
export function replyParts(parts: ChatPart[]): ChatPart[] {
  return segmentParts(parts).map((segment): ChatPart => {
    if (segment.type === 'part' || segment.type === 'data') {
      return segment.part;
    }
    if (segment.type === 'run') {
      return {
        type: 'data-activity',
        id: segment.activity.runId,
        data: segment.activity,
      } as ActivityMarker;
    }
    if (segment.parts.length === 1) {
      return segment.parts[0];
    }
    const { runId, group, count, pullRequests } = segment;
    return {
      type: 'data-steps',
      data: { runId, group, count, ...(pullRequests && { pullRequests }) },
    } as StepsPlaceholder;
  });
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
      runId = segment.activity.runId;
    } else if (segment.type === 'work' && segment.pullRequests) {
      for (const pull of segment.pullRequests) {
        published.set(
          `${pull.owner}/${pull.repo}#${pull.number}`.toLowerCase(),
          pull,
        );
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
