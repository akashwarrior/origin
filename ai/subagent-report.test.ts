import { describe, expect, it } from 'vitest';

import { parseSubagentReport, subagentReportMessage } from './subagent-report';

const base = {
  id: 'subagent-1',
  name: 'Subagent 1',
  title: 'Map the "auth" flow',
  stillRunning: [],
};

describe('parseSubagentReport', () => {
  it('reads back a finished report, without the still-running note', () => {
    const text = subagentReportMessage({
      ...base,
      status: 'done',
      text: 'Sessions are created in lib/auth.\n\n- one\n- two',
      stillRunning: [{ id: 'subagent-2', name: 'Subagent 2', title: 'Tests' }],
    });
    expect(parseSubagentReport(text)).toEqual({
      id: 'subagent-1',
      name: 'Subagent 1',
      title: "Map the 'auth' flow",
      status: 'done',
      returned: 'Sessions are created in lib/auth.\n\n- one\n- two',
    });
  });

  it('returns the error of a failed subagent and nothing for a stopped one', () => {
    expect(
      parseSubagentReport(
        subagentReportMessage({
          ...base,
          status: 'failed',
          text: 'Out of steps',
        }),
      )?.returned,
    ).toBe('Out of steps');
    expect(
      parseSubagentReport(
        subagentReportMessage({ ...base, status: 'stopped', text: '' }),
      )?.returned,
    ).toBe('');
  });

  it('ignores other text', () => {
    expect(parseSubagentReport('Hello')).toBeNull();
  });
});
