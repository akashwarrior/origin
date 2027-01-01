import { expect, it } from 'vitest';

import { repairToolInput } from '@/ai/tool-input-repair';

it('leaves valid input alone and drops unknown keys', () => {
  expect(
    repairToolInput(JSON.stringify({ path: '/w/a.ts', edits: [] }), {
      path: {},
      edits: { type: 'array' },
    }),
  ).toBeNull();
  expect(
    repairToolInput(JSON.stringify({ path: 'p', extra: 1 }), { path: {} }),
  ).toEqual({ path: 'p' });
});

it('unwraps a list sent as a string even when its code has raw line breaks', () => {
  // Valid JSON except for the raw line breaks inside the strings, as models send it.
  const edits = JSON.stringify([
    {
      oldString: 'cur.execute(f"SELECT")\n    return x',
      newString: 'cur.execute("SELECT ?", (a,))\n    return x',
    },
  ]).replaceAll('\\n', '\n');
  const repaired = repairToolInput(JSON.stringify({ path: '/w/a.py', edits }), {
    path: {},
    edits: { type: 'array' },
  });
  expect(repaired).toMatchObject({
    edits: [{ oldString: 'cur.execute(f"SELECT")\n    return x' }],
  });
});

it('clamps a number past its limit', () => {
  expect(
    repairToolInput(JSON.stringify({ pattern: 'x', context: 15 }), {
      pattern: {},
      context: { maximum: 10, minimum: 0 },
    }),
  ).toEqual({ pattern: 'x', context: 10 });
});

it('escapes raw control characters in top-level tool arguments', () => {
  const raw = '{"path":"/w/a.ts","content":"line 1\nline 2\tindented"}';
  expect(repairToolInput(raw, { path: {}, content: {} })).toEqual({
    path: '/w/a.ts',
    content: 'line 1\nline 2\tindented',
  });
});

it('requires an explicit replacement and preserves JSON source as text', () => {
  const properties = { path: { type: 'string' }, edits: { type: 'array' } };
  const input = { path: 'settings.json', oldString: '{"value": 1}' };
  for (const newString of [undefined, null, false]) {
    expect(
      repairToolInput(JSON.stringify({ ...input, newString }), properties),
    ).toBeNull();
  }
  for (const newString of ['new value', '', '[1,2]']) {
    expect(
      repairToolInput(JSON.stringify({ ...input, newString }), properties),
    ).toEqual({
      path: input.path,
      edits: [{ oldString: input.oldString, newString, replaceAll: false }],
    });
  }
});

it('repairs parsed arguments without mutating the original tool call', () => {
  const input = {
    path: 'a',
    edits: '[{"oldString":"a","newString":"b"}]',
    extra: true,
  };
  expect(
    repairToolInput(input, { path: {}, edits: { type: 'array' } }),
  ).toEqual({
    path: 'a',
    edits: [{ oldString: 'a', newString: 'b' }],
  });
  expect(input.extra).toBe(true);
  expect(typeof input.edits).toBe('string');
});
