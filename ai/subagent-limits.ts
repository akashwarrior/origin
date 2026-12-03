/** How deep subagents may nest: 1 lets the session's agent start them, 3 lets theirs start their own twice more. */
export const MAX_SUBAGENT_DEPTH = 3;
/** The default for users who haven't chosen (Settings > Agent). */
export const DEFAULT_SUBAGENT_DEPTH = 3;
