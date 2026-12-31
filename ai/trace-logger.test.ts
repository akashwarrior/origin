import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';

import { TraceLogger } from '@/ai/trace-logger';

it('keeps structured tool metadata without persisting failure details', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'agent-trace-'));
  try {
    const logger = new TraceLogger(directory);
    await logger.write('tool.execution_finished', {
      toolName: 'editFile',
      errorCode: 'NO_MATCH',
      detail: 'private input',
    });
    await logger.write('generation.source_error', {
      error: new Error('private provider detail'),
    });
    await logger.write('tool.call_rejected', {
      errorCode: 'private free-form detail',
      detail: 'private arguments',
    });
    const trace = await readFile(logger.filePath, 'utf8');
    expect(trace).toContain('editFile');
    expect(trace).toContain('NO_MATCH');
    expect(trace).not.toContain('private');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
