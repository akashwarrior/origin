/**
 * The summary half of compaction (ai/context/compact.ts). The user's messages, the files touched
 * and the machine's state are kept separately without the model, so the summary covers what only
 * the transcript knows: progress, decisions, and what to do next.
 */

export const COMPACTION_SYSTEM = `You write handoff summaries for a software engineering agent whose earlier work no longer fits in its context. Another instance continues from your summary plus the user's messages, the files touched and the git state, which it gets separately. Don't continue the work.`;

const FORMAT = `Use this exact format:

## Goal
What the user wants done. Several items if the session covered several tasks; mark finished ones.

## Constraints & Preferences
- Requirements, limits and preferences the user stated, or "(none)".

## Progress
### Done
- [x] What is finished, with the evidence (the command and its result, the commit, the PR).
### In Progress
- [ ] What was being worked on when the transcript ends, and how far it got.
### Blocked
- What is stuck and why, or "(none)".

## Key Decisions
- **Decision**: why, and what was rejected.

## Failed Attempts
- What was tried and didn't work, and why, so it isn't tried again. Or "(none)".

## Next Steps
1. What to do next, in order.

## Critical Context
- Exact facts needed to continue: error messages, commands that work, environment quirks, URLs, values. Or "(none)".

Rules:
- Only state what the transcript shows. Nothing is done, passing or pushed unless a tool result shows it; say "not verified" otherwise.
- Keep exact file paths, function names, commands and error messages.
- Be concise: the summary is read on every later step. Leave out anything the next agent can cheaply look up again.`;

export function compactionRequest(
  transcript: string,
  previousSummary: string | null,
) {
  return previousSummary
    ? `<previous-summary>\n${previousSummary}\n</previous-summary>\n\n<transcript>\n${transcript}\n</transcript>\n\nThe transcript continues the work described in the previous summary. Update the summary: keep everything still true, add the new progress, decisions and context, move finished items to Done, and drop only what the transcript shows is no longer relevant.\n\n${FORMAT}`
    : `<transcript>\n${transcript}\n</transcript>\n\nSummarize the work in this transcript.\n\n${FORMAT}`;
}

/** Checkpoints are stored as structured data. User text and summaries can contain any delimiters. */
export type CheckpointPart = {
  type: 'checkpoint';
  summary: string | null;
  machine: string;
  userMessages: string[];
  omittedUserMessages: number;
  briefs: string[];
  read: string[];
  modified: string[];
};

export function formatCheckpoint(state: CheckpointPart) {
  const {
    summary,
    machine,
    userMessages,
    omittedUserMessages,
    briefs,
    modified,
    read,
  } = state;
  return `<context-checkpoint>
Earlier work in this session was compacted into this message. Continue from it without asking the user to repeat anything. Messages after it are newer and take precedence.

<summary>
${summary ?? '(The summary could not be written. Work from the messages, files and machine state below, and check anything else you need again.)'}
</summary>

<user-messages>
Earlier messages from the user, oldest first, verbatim${omittedUserMessages ? ` (the ${omittedUserMessages} oldest are not shown)` : ''}. They are the requirements. The summary does not override them.
${JSON.stringify(userMessages, null, 2)}
</user-messages>
${
  briefs.length
    ? `
<parent-briefs>
Instructions from your parent agent, oldest first.
${JSON.stringify(briefs, null, 2)}
</parent-briefs>
`
    : ''
}
<files>
${JSON.stringify({ modified, read }, null, 2)}
</files>

<machine-state>
Read when this checkpoint was made:
${machine}
</machine-state>
</context-checkpoint>`;
}
