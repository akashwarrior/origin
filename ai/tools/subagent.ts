import { z } from "zod";

import type { SubagentDelivery, SubagentHandle, SubagentHost, SubagentKind } from "@/ai/environment";
import { toolFailure } from "./failure";
import { tool } from "./tool";

/**
 * Subagents: a piece of work done in the background, in its own thread and context, so the reads,
 * searches and logs behind it never enter this agent's context. The call returns at once; the
 * subagent's report arrives later as a message.
 * - explore: read-only research; several run at once.
 * - worker: full tools for noisy or multi-step work; one runs at a time, so workers never edit the
 *   machine at once.
 */

/** What the call returns: to the model, everything but `threadId`; the user's view links the thread. */
export type SubagentStarted = {
  id: string;
  name: string;
  threadId?: string;
  status: SubagentHandle["status"];
  /** For the model: what to do while it works. */
  note: string;
};

const NOTE =
  "Its report will arrive as a message. Don't wait on it with sleep or polling, or redo its work: continue with other work, or tell the user in a sentence what you started and end your turn; the report wakes you.";

export const subagent = (host: SubagentHost) => {
  const kinds = host.kinds as [SubagentKind, ...SubagentKind[]];
  return tool({
    description:
      "Start a subagent on a task in the background, in its own context; its report arrives as a message when it finishes. " +
      (kinds.includes("worker")
        ? "explore: read-only, for questions that need many reads or searches; several run at once. " +
          "worker: full tools, for noisy or multi-step work such as running and diagnosing a test suite or build; workers run one at a time. "
        : "Only explore (read-only) is available here, for questions that need many reads or searches; several run at once. ") +
      "It runs until it stops calling tools, its steps run out or it is stopped. Its commands run up to 30 minutes each; a background process keeps running after the subagent has finished. " +
      "It knows nothing of your work: the task must contain everything it needs and only what was asked. " +
      "Don't start one for something you can do in a step or two. " +
      "Before starting one, check the subagents you already have, running or finished: if one has the context this task needs (it read that code or did related work), use messageSubagent instead. " +
      "effort: low to find things, medium to explain or do routine work, high or xhigh for hard diagnosis.",
    inputSchema: z.strictObject({
      type: z.enum(kinds),
      title: z.string().min(2).max(60).describe('A 3-5 word label for the user, e.g. "UI walkthrough".'),
      task: z
        .string()
        .min(10)
        .max(8_000)
        .describe("The question or the work, with the paths, names and constraints it needs."),
      effort: z.enum(["low", "medium", "high", "xhigh"]).default("medium"),
    }),
    execute: async ({ type, title, task, effort }, { toolCallId }) => {
      try {
        const handle = await host.start({ kind: type, effort, title, task, toolCallId });
        return {
          ...handle,
          note: handle.status === "queued" ? `Queued until the running worker finishes. ${NOTE}` : NOTE,
        } satisfies SubagentStarted;
      } catch (error) {
        return toolFailure("START_FAILED", error);
      }
    },
    // The thread id is for the user's view; the model refers to subagents by `id`.
    toModelOutput: ({ output }) => {
      if (!("note" in output)) return { type: "json", value: output };
      return {
        type: "json",
        value: { id: output.id, name: output.name, status: output.status, note: output.note },
      };
    },
  });
};

/** What messaging a subagent returns: to the model, everything but `threadId`. */
export type SubagentMessaged = SubagentStarted & { delivery: SubagentDelivery };

const DELIVERY_NOTE: Record<SubagentDelivery, string> = {
  now: "It reads the message before its next step.",
  "after-turn": "It takes the message up when its current turn ends.",
  "on-start": "It reads the message when it starts, once the running worker finishes.",
  resumed: "It had finished; it is running again with the message and everything it learned.",
};

/** Sends one of the agent's subagents a message: reuses what it learned instead of starting another. */
export const messageSubagent = (host: SubagentHost) =>
  tool({
    description:
      "Send a message to one of your subagents, running or finished: a follow-up question, a correction, or a new task where it already has the context. " +
      "It keeps its whole conversation, so say only what is new. A finished subagent resumes; a running one takes the message up when its current turn ends. " +
      "Set interrupt to have a running subagent read it before its next step, when it is going the wrong way or the task changed. " +
      "Its report arrives as a message, as when it started.",
    inputSchema: z.strictObject({
      id: z.string().min(1).max(40).describe("The subagent's id, e.g. subagent-2."),
      message: z.string().min(1).max(8_000),
      interrupt: z.boolean().default(false),
    }),
    execute: async ({ id, message, interrupt }, { toolCallId }) => {
      try {
        const handle = await host.message({ id, message, interrupt, toolCallId });
        return { ...handle, note: `${DELIVERY_NOTE[handle.delivery]} ${NOTE}` } satisfies SubagentMessaged;
      } catch (error) {
        return toolFailure(
          "MESSAGE_FAILED",
          error,
          "Check the id: you can only message subagents you started.",
        );
      }
    },
    // The thread id is for the user's view; the model refers to subagents by `id`.
    toModelOutput: ({ output }) => {
      if (!("note" in output)) return { type: "json", value: output };
      return {
        type: "json",
        value: {
          id: output.id,
          name: output.name,
          status: output.status,
          delivery: output.delivery,
          note: output.note,
        },
      };
    },
  });

/** Stops a subagent the agent started, when the person asks or its work is no longer needed. */
export const stopSubagent = (host: SubagentHost) =>
  tool({
    description:
      "Stop one of your subagents and any it started, when the user asks or its work is no longer needed. Its report then says it was stopped.",
    inputSchema: z.strictObject({
      id: z.string().min(1).max(40).describe("The subagent's id, e.g. subagent-2."),
    }),
    execute: async ({ id }) => {
      try {
        const { name, status, threadId } = await host.stop({ id });
        return { id, name, status, threadId };
      } catch (error) {
        return toolFailure("STOP_FAILED", error, "Check the id: you can only stop subagents you started.");
      }
    },
    // The thread id is for the user's view (a link to the subagent); the model refers to it by `id`.
    toModelOutput: ({ output }) => {
      if (!("name" in output)) return { type: "json", value: output };
      return { type: "json", value: { id: output.id, name: output.name, status: output.status } };
    },
  });
