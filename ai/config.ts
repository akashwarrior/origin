import OpenAI from "openai";
import type {
  ResponseCreateParamsStreaming,
  ResponseStreamEvent,
} from "openai/resources/responses/responses";

/**
 * Muse Ember 1.1 on Meta's OpenAI-compatible Responses API, through the official OpenAI client.
 * Settings follow Meta's model docs (https://dev.meta.ai/docs/muse-ember, /docs/reasoning,
 * /docs/tool-calling, /docs/protocols/responses).
 */

export const MODEL = "muse-ember-1.1";

/** List prices per million tokens (https://dev.meta.ai/models/muse-ember), for the per-run scorecard. */
export const PRICE_PER_MILLION = {
  input: 0.07,
  cachedInput: 0.002,
  output: 0.35,
} as const;

/** How long the model thinks. Muse Ember 1.1 supports "minimal" through "max". */
export type ReasoningEffort =
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max";

type ModelSettings = {
  reasoningEffort: ReasoningEffort;
  /** Lets one step ask for several tools at once (the API's default). */
  parallelToolCalls: boolean;
  /** Asks for summaries of the reasoning, for calls whose thinking the user watches. */
  showThinking: boolean;
};

/** Each kind of model call the app makes, and how it should think. */
const SETTINGS = {
  /** The session's agent: long tool loops, where depth pays for itself. */
  agent: {
    reasoningEffort: "max",
    parallelToolCalls: true,
    showThinking: true,
  },
  /** Subagents: the agent picks the effort per task; the user watches them in their own tab. */
  subagent: {
    reasoningEffort: "medium",
    parallelToolCalls: true,
    showThinking: true,
  },
  /** Read-only questions about the session, answered alongside it. */
  sideChat: {
    reasoningEffort: "high",
    parallelToolCalls: true,
    showThinking: false,
  },
  /**
   * Condensing a long transcript into a handoff summary (ai/context/compact.ts): no tools. Medium
   * effort: the reasoning shares the output cap with the summary, and a cut-off summary is dropped.
   */
  compaction: {
    reasoningEffort: "medium",
    parallelToolCalls: false,
    showThinking: false,
  },
  /** A few words naming a session. */
  title: {
    reasoningEffort: "minimal",
    parallelToolCalls: false,
    showThinking: false,
  },
} satisfies Record<string, ModelSettings>;

export type ModelPurpose = keyof typeof SETTINGS;

/** The request fields for one kind of call. */
export function requestSettings(
  purpose: ModelPurpose,
  {
    promptCacheKey,
    reasoningEffort,
  }: { promptCacheKey?: string; reasoningEffort?: ReasoningEffort } = {},
) {
  const settings: ModelSettings = SETTINGS[purpose];
  return {
    model: MODEL,
    reasoning: {
      effort: reasoningEffort ?? settings.reasoningEffort,
      // Meta returns about a sentence of summary for "auto". Calls nobody watches skip it: on short
      // calls the summary can come back as plain text, mixed into the answer.
      ...(settings.showThinking && { summary: "auto" as const }),
    },
    // Stateless replay, the mode Meta recommends for tool loops: with store off, each response carries
    // its reasoning encrypted, and the next step sends it back instead of pointing at a stored response.
    store: false,
    include: ["reasoning.encrypted_content" as const],
    parallel_tool_calls: settings.parallelToolCalls,
    // Keeps a conversation's requests on the backend that already holds its prompt prefix.
    ...(promptCacheKey && {
      prompt_cache_key: promptCacheKey,
      prompt_cache_retention: "24h" as const,
    }),
  };
}

export type ModelRequest = Omit<ResponseCreateParamsStreaming, "stream">;

/** Streams one model response. Tests swap in a fake (ai/test/fakes.ts). */
export type ModelClient = {
  stream(
    request: ModelRequest,
    signal?: AbortSignal,
  ): Promise<AsyncIterable<ResponseStreamEvent>>;
};

let client: ModelClient | undefined;

export function modelClient(): ModelClient {
  if (client) return client;
  const openai = new OpenAI({
    apiKey: process.env.MUSE_API_KEY,
    baseURL: "https://api.meta.ai/v1",
    // Long runs meet rate limits and transient provider errors; retry the request rather than fail the run.
    maxRetries: 4,
    timeout: 10 * 60_000,
  });
  client = {
    stream: (request, signal) =>
      openai.responses.create({ ...request, stream: true }, { signal }),
  };
  return client;
}

/** For tests: use `fake` for every model call until reset with `undefined`. */
export function setModelClient(fake: ModelClient | undefined) {
  client = fake;
}
