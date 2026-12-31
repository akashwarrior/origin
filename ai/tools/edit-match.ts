/**
 * Finding the text an edit replaces. Exact first; then line by line ignoring trailing whitespace,
 * typographic quotes and dashes, and non-breaking spaces, which models often get wrong when they
 * copy code (pi and OpenCode do the same). Windows line endings are kept. On a miss, the closest
 * lines in the file come back so the next attempt can copy them.
 */

type Edit = { oldString: string; newString: string; replaceAll?: boolean };

type EditResult =
  | {
      ok: true;
      content: string;
      replacements: number;
      line: number;
      fuzzy: boolean;
    }
  | {
      ok: false;
      code: 'NO_MATCH' | 'AMBIGUOUS_MATCH';
      message: string;
      recovery: string;
    };

function normalizeLine(line: string) {
  return line
    .replace(/[‘’‚‛′]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/[‐-―−]/g, '-')
    .replace(/[   ]/g, ' ')
    .trimEnd();
}

const toLf = (text: string) => text.replace(/\r\n/g, '\n');

/** The best partial match with two lines of context on each side, numbered. */
function nearest(lines: string[], wanted: string[]) {
  const target = wanted.map(line => line.trim()).filter(Boolean);
  if (!target.length) {
    return null;
  }
  let best = { start: -1, score: 0 };
  for (let start = 0; start < lines.length; start++) {
    let score = 0;
    for (let i = 0; i < wanted.length && start + i < lines.length; i++) {
      if (lines[start + i].trim() === wanted[i].trim() && wanted[i].trim()) {
        score++;
      }
    }
    if (score > best.score) {
      best = { start, score };
    }
  }
  if (best.start < 0) {
    return null;
  }
  const from = Math.max(0, best.start - 2);
  const to = Math.min(lines.length, best.start + wanted.length + 2);
  return lines
    .slice(from, to)
    .map((line, i) => `${from + i + 1}\t${line}`)
    .join('\n');
}

export function applyEdit(
  content: string,
  { oldString, newString, replaceAll = false }: Edit,
): EditResult {
  // Work in LF; write back CRLF if that's what the file uses throughout.
  const crlf = content.includes('\r\n') && !/(^|[^\r])\n/.test(content);
  const text = toLf(content);
  const old = toLf(oldString);
  const replacement = toLf(newString);
  const done = (
    next: string,
    replacements: number,
    index: number,
    fuzzy: boolean,
  ): EditResult => ({
    ok: true,
    content: crlf ? next.replace(/\n/g, '\r\n') : next,
    replacements,
    line: text.slice(0, index).split('\n').length,
    fuzzy,
  });

  const ambiguous: EditResult = {
    ok: false,
    code: 'AMBIGUOUS_MATCH',
    message: 'oldString matches multiple places',
    recovery: 'Add surrounding lines to make it unique, or set replaceAll.',
  };
  const first = text.indexOf(old);
  if (first >= 0) {
    if (replaceAll) {
      const parts = text.split(old);
      return done(parts.join(replacement), parts.length - 1, first, false);
    }
    if (text.indexOf(old, first + 1) >= 0) {
      return ambiguous;
    }
    const next =
      text.slice(0, first) + replacement + text.slice(first + old.length);
    return done(next, 1, first, false);
  }

  // Line by line, as whole lines: a trailing newline on oldString is not a line of its own.
  const lines = text.split('\n');
  const trailing = old.endsWith('\n');
  const wanted = (trailing ? old.slice(0, -1) : old).split('\n');
  const normalized = lines.map(normalizeLine);
  const target = wanted.map(normalizeLine);
  // A trailing newline consumes the separator after the last matched line.
  const offsets = [0];
  for (const line of lines) {
    offsets.push(offsets.at(-1)! + line.length + 1);
  }
  let index = -1;
  let cursor = 0;
  let count = 0;
  const parts: string[] = [];
  for (
    let start = 0;
    start + target.length <= lines.length - Number(trailing);
    start++
  ) {
    if (!target.every((line, i) => normalized[start + i] === line)) {
      continue;
    }
    if (index < 0) {
      index = offsets[start];
    } else if (!replaceAll) {
      return ambiguous;
    }
    parts.push(text.slice(cursor, offsets[start]), replacement);
    cursor = offsets[start + target.length] - (trailing ? 0 : 1);
    count++;
    if (replaceAll) {
      start += target.length - 1;
    }
  }
  if (!count) {
    const near = nearest(lines, wanted);
    return {
      ok: false,
      code: 'NO_MATCH',
      message: 'oldString was not found',
      recovery: near
        ? `The closest lines in the file are below; copy the exact text from them (with line numbers removed):\n${near}`
        : 'Read the file again and copy the exact text, including indentation.',
    };
  }
  parts.push(text.slice(cursor));
  return done(parts.join(''), count, index, true);
}

/** Applies edits in order; all or nothing. */
export function applyEdits(content: string, edits: Edit[]) {
  let current = content;
  const applied: Array<{ line: number; replacements: number; fuzzy: boolean }> =
    [];
  for (const [index, edit] of edits.entries()) {
    const result = applyEdit(current, edit);
    if (!result.ok) {
      return { ...result, index };
    }
    current = result.content;
    applied.push({
      line: result.line,
      replacements: result.replacements,
      fuzzy: result.fuzzy,
    });
  }
  return { ok: true as const, content: current, applied };
}
