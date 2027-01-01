import { describe, expect, it } from 'vitest';

import { applyEdit, applyEdits } from '@/ai/tools/edit-match';

const source =
  "function total(items) {\n  const label = 'Total';   \n  return items.length;\n}\n";

describe('applyEdit', () => {
  it('replaces an exact, unique match', () => {
    const result = applyEdit(source, {
      oldString: '  return items.length;',
      newString: '  return items.reduce((a, b) => a + b, 0);',
    });
    expect(result).toMatchObject({ ok: true, fuzzy: false });
    expect(result.ok && result.content).toContain('items.reduce');
  });

  it('refuses an ambiguous match unless replaceAll is set', () => {
    const text = 'a();\na();\n';
    expect(
      applyEdit(text, { oldString: 'a();', newString: 'b();' }),
    ).toMatchObject({
      ok: false,
      code: 'AMBIGUOUS_MATCH',
    });
    expect(
      applyEdit(text, {
        oldString: 'a();',
        newString: 'b();',
        replaceAll: true,
      }),
    ).toMatchObject({
      ok: true,
      content: 'b();\nb();\n',
    });
  });

  it.each([
    ['aaa', 'aa', 'xa'],
    ['a  \na  \na  \n', 'a\na\n', 'xa  \n'],
  ])(
    'rejects overlapping starts in %j unless replacing all',
    (content, oldString, expected) => {
      const edit = { oldString, newString: 'x' };
      expect(applyEdit(content, edit)).toMatchObject({
        code: 'AMBIGUOUS_MATCH',
      });
      expect(applyEdit(content, { ...edit, replaceAll: true })).toMatchObject({
        content: expected,
      });
    },
  );

  it('consumes only the separators in a fuzzy match', () => {
    const edit = { oldString: 'a\n', newString: 'x', replaceAll: true };
    expect(applyEdit('a  \r\nb\r\na  \r\nc', edit)).toMatchObject({
      content: 'xb\r\nxc',
    });
    expect(applyEdit('a  \nb', { ...edit, newString: 'x\n' })).toMatchObject({
      content: 'x\nb',
    });
  });

  it('forgives trailing whitespace and typographic quotes', () => {
    const result = applyEdit(source, {
      oldString: '  const label = ‘Total’;\n  return items.length;',
      newString: "  const label = 'Sum';\n  return items.length;",
    });
    expect(result).toMatchObject({ ok: true, fuzzy: true });
    expect(result.ok && result.content).toBe(
      "function total(items) {\n  const label = 'Sum';\n  return items.length;\n}\n",
    );
  });

  it('keeps Windows line endings', () => {
    const crlf = source.replace(/\n/g, '\r\n');
    const result = applyEdit(crlf, {
      oldString: '  return items.length;\n}',
      newString: '  return 0;\n}',
    });
    expect(result.ok && result.content).toBe(
      "function total(items) {\r\n  const label = 'Total';   \r\n  return 0;\r\n}\r\n",
    );
  });

  it('deletes lines cleanly on fuzzy match without leaving a blank line', () => {
    const result = applyEdit(source, {
      oldString: '  const label = ‘Total’;\n',
      newString: '',
    });
    expect(result).toMatchObject({ ok: true, fuzzy: true });
    expect(result.ok && result.content).toBe(
      'function total(items) {\n  return items.length;\n}\n',
    );
  });

  it('bounds recovery text when the nearest match borders a minified line', () => {
    const result = applyEdit(`header\n${'x'.repeat(100_000)}`, {
      oldString: 'header\nwrong line',
      newString: 'fixed',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.recovery).toContain('1\theader');
      expect(result.recovery.length).toBeLessThan(6_500);
    }
  });

  it('shows the closest lines on a miss', () => {
    const result = applyEdit(source, {
      oldString: 'function total(list) {\n  return items.length;',
      newString: 'x',
    });
    expect(result).toMatchObject({ ok: false, code: 'NO_MATCH' });
    expect(!result.ok && result.recovery).toContain(
      '3\t  return items.length;',
    );
  });
});

describe('applyEdits', () => {
  it('applies edits in order, and none if one fails', () => {
    expect(
      applyEdits('a\nb\n', [
        { oldString: 'a', newString: 'x' },
        { oldString: 'x\nb', newString: 'y' },
      ]),
    ).toMatchObject({ ok: true, content: 'y\n' });
    expect(
      applyEdits('a\nb\n', [
        { oldString: 'a', newString: 'x' },
        { oldString: 'missing', newString: 'y' },
      ]),
    ).toMatchObject({ ok: false, index: 1 });
  });
});
