/** After a reply was cut off at the output limit. */
export const CONTINUE_CUT_OFF = `Your last response was cut off at the output limit. Continue where it stopped; split a large file or edit into smaller parts.`;

/** After the agent stops without calling a tool while its own plan still has unfinished steps. */
export function incompletePlanMessage(remaining: string[]) {
  return `Your plan still has unfinished steps:\n${remaining.map(title => `- ${title}`).join('\n')}\n\nContinue working through them (or mark completed steps done with updatePlan and explain anything blocked), then write your final reply; it replaces the previous one.`;
}

/** After the same call failed several times in a row with the same input. */
export function stuckMessage(toolName: string, times: number) {
  return `The same ${toolName} call has failed ${times} times in a row with the same input. Don't repeat it: check the error and your assumptions (paths, working directory, versions, what is installed), then try a different approach.`;
}
