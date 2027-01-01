import { expect, it, vi } from 'vitest';
import { sideChatInstructions } from './side-chat.server';

const findMany = vi.hoisted(() => vi.fn());
vi.mock('server-only', () => ({}));
vi.mock('@/lib/prisma', () => ({ default: { chatMessage: { findMany } } }));

it('reads the newest part of the main thread in order and stops once the context is full', async () => {
  const reply = {
    id: 'answer',
    role: 'ASSISTANT',
    parts: [
      { type: 'data-steps', data: { runId: 'first', count: 2 } },
      { type: 'data-steps', data: { runId: 'second', count: 2 } },
      { type: 'text', text: 'Tests passed' },
    ],
    responseOf: [
      {
        id: 'second',
        activity: [
          { type: 'reasoning', text: 'private reasoning' },
          {
            type: 'tool-shell',
            input: { command: 'npm test' },
            state: 'output-available',
            output: { exitCode: 0, output: 'private output' },
          },
        ],
      },
      {
        id: 'first',
        activity: [
          { type: 'reasoning', text: 'private reasoning' },
          {
            type: 'tool-readFile',
            input: { path: 'README.md' },
            state: 'output-available',
            output: {},
          },
        ],
      },
    ],
  };
  const rows = [
    reply,
    ...Array.from({ length: 59 }, (_, index) => ({
      id: String(index + 1),
      role: 'USER',
      parts: [
        { type: 'text', text: index === 24 ? 'x'.repeat(40_000) : 'hello' },
      ],
    })),
  ];
  findMany.mockImplementation(({ cursor, take, skip }) => {
    const start = cursor ? Number(cursor.id) + skip : 0;
    return rows.slice(start, start + take);
  });
  const prompt = await sideChatInstructions('one', null);
  expect(findMany).toHaveBeenCalledTimes(2);
  expect(prompt).toContain('…(earlier part omitted)');
  expect(prompt).toContain(
    '[message 20] User: hello\n\n[message 19] User: hello',
  );
  expect(prompt).toMatch(
    /\[message 1\] User: hello\n\[message answer\]\n  read README.md\n  ran: npm test \(exit 0\)\nAgent: Tests passed$/,
  );
  expect(prompt).not.toContain('private output');
});
