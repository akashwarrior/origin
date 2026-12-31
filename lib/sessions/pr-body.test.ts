import { expect, it } from 'vitest';

import { withSessionLink } from '@/lib/sessions/pr-body';

it('links the PR to its session once, even after updates', () => {
  const first = withSessionLink(
    'Fixes the cart total.',
    's1',
    'http://localhost:3000/',
  );
  expect(first).toContain(
    '[view the session](http://localhost:3000/sessions/s1)',
  );
  const updated = withSessionLink(
    `${first.replace('Fixes', 'Fixed')}`,
    's1',
    'http://localhost:3000',
  );
  expect(updated.match(/view the session/g)).toHaveLength(1);
  expect(updated.startsWith('Fixed the cart total.')).toBe(true);
});

it('leaves the body alone without an app URL', () => {
  expect(withSessionLink('Body', 's1', '')).toBe('Body');
});
