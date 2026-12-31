/**
 * A subagent's report as its parent receives it: a message of its own, which the chat also reads
 * back (`parseSubagentReport`) to show "Researcher finished" with what it returned.
 */

type SubagentReportStatus = 'done' | 'stopped' | 'failed';

/** A subagent's report as the message its parent receives. */
export function subagentReportMessage(report: {
  id: string;
  name: string;
  title: string;
  status: SubagentReportStatus;
  text: string;
  stillRunning: Array<{ id: string; name: string; title: string }>;
}) {
  const body =
    report.status === 'done'
      ? report.text
      : report.status === 'stopped'
        ? 'This subagent was stopped before it finished. Carry on without its result, or do the work yourself.'
        : `The subagent failed: ${report.text}. Do the work yourself, or start a new one with a narrower task.`;
  const running = report.stillRunning.length
    ? `\n\nStill running: ${report.stillRunning.map(child => `${child.name} (${child.id}, ${child.title})`).join(', ')}.`
    : '';
  return `<subagent-report id="${report.id}" name="${report.name}" title="${report.title.replace(/"/g, "'")}" status="${report.status}">\n${body}${running}\n</subagent-report>`;
}

const REPORT =
  /^<subagent-report id="([^"]*)" name="([^"]*)" title="([^"]*)" status="(done|stopped|failed)">\n([\s\S]*)\n<\/subagent-report>$/;

/**
 * A report message read back for the person: who reported, how it ended, and what it returned (its
 * report when done, the error when it failed, nothing when it was stopped). Null for any other text.
 */
export function parseSubagentReport(text: string) {
  const match = text.trim().match(REPORT);
  if (!match) {
    return null;
  }
  const [, id, name, title, status, rest] = match;
  const body = rest.replace(/\n\nStill running: [^\n]*\.$/, '');
  const returned =
    status === 'done'
      ? body
      : status === 'failed'
        ? (body.match(
            /^The subagent failed: ([\s\S]*)\. Do the work yourself/,
          )?.[1] ?? '')
        : '';
  return {
    id,
    name,
    title,
    status: status as SubagentReportStatus,
    returned: returned.trim(),
  };
}
