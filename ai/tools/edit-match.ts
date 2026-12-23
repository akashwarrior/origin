/**
 * Finding the text an edit replaces. Exact first; then line by line ignoring trailing whitespace,
 * typographic quotes and dashes, and non-breaking spaces, which models often get wrong when they
 * copy code (pi and OpenCode do the same). Windows line endings are kept. On a miss, the closest
 * lines in the file come back so the next attempt can copy them.
 */

export type Edit = { oldString: string; newString: string; replaceAll?: boolean };

export type EditResult =
  | { ok: true; content: string; replacements: number; line: number; fuzzy: boolean }
  | { ok: false; code: "NO_MATCH" | "AMBIGUOUS_MATCH"; message: string; recovery: string };

function normalizeLine(line: string) {
  return line
    .replace(/[‘’‚‛′]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/[‐-―−]/g, "-")
    .replace(/[   ]/g, " ")
    .trimEnd();
}

const toLf = (text: string) => text.replace(/\r\n/g, "\n");

/** Up to `limit` lines around the best partial match, numbered, to show on a miss. */
function nearest(lines: string[], wanted: string[]) {
  const target = wanted.map((line) => line.trim()).filter(Boolean);
  if (!target.length) return null;
  let best = { start: -1, score: 0 };
  for (let start = 0; start < lines.length; start++) {
    let score = 0;
    for (let i = 0; i < wanted.length && start + i < lines.length; i++) {
      if (lines[start + i].trim() === wanted[i].trim() && wanted[i].trim()) score++;
    }
    if (score > best.score) best = { start, score };
  }
  if (best.start < 0) return null;
  const from = Math.max(0, best.start - 2);
  const to = Math.min(lines.length, best.start + wanted.length + 2);
  return lines
    .slice(from, to)
    .map((line, i) => `${from + i + 1}\t${line}`)
    .join("\n");
}

export function applyEdit(content: string, { oldString, newString, replaceAll = false }: Edit): EditResult {
  // Work in LF; write back CRLF if that's what the file uses throughout.
  const crlf = content.includes("\r\n") && !/(^|[^\r])\n/.test(content);
  const text = toLf(content);
  const old = toLf(oldString);
  const replacement = toLf(newString);
  const done = (next: string, replacements: number, index: number, fuzzy: boolean): EditResult => ({
    ok: true,
    content: crlf ? next.replace(/\n/g, "\r\n") : next,
    replacements,
    line: text.slice(0, index).split("\n").length,
    fuzzy,
  });

  const count = text.split(old).length - 1;
  if (count > 1 && !replaceAll) {
    return {
      ok: false,
      code: "AMBIGUOUS_MATCH",
      message: `oldString occurs ${count} times`,
      recovery: "Add surrounding lines to make it unique, or set replaceAll.",
    };
  }
  if (count > 0) {
    return done(
      replaceAll ? text.split(old).join(replacement) : text.replace(old, () => replacement),
      count,
      text.indexOf(old),
      false,
    );
  }

  // Line by line, as whole lines: a trailing newline on oldString is not a line of its own.
  const lines = text.split("\n");
  const trailing = old.endsWith("\n");
  const wanted = (trailing ? old.slice(0, -1) : old).split("\n");
  const normalized = lines.map(normalizeLine);
  const target = wanted.map(normalizeLine);
  const starts: number[] = [];
  for (let start = 0; start + target.length <= lines.length; start++) {
    if (target.every((line, i) => normalized[start + i] === line)) {
      starts.push(start);
      start += target.length - 1;
    }
  }
  if (starts.length > 1 && !replaceAll) {
    return {
      ok: false,
      code: "AMBIGUOUS_MATCH",
      message: `oldString matches ${starts.length} places (ignoring trailing whitespace and quote styles)`,
      recovery: "Add surrounding lines to make it unique, or set replaceAll.",
    };
  }
  if (!starts.length) {
    const near = nearest(lines, wanted);
    return {
      ok: false,
      code: "NO_MATCH",
      message: "oldString was not found",
      recovery: near
        ? `The closest lines in the file are below; copy the exact text from them (with line numbers removed):\n${near}`
        : "Read the file again and copy the exact text, including indentation.",
    };
  }
  const newLines =
    trailing && replacement === ""
      ? []
      : (trailing && replacement.endsWith("\n") ? replacement.slice(0, -1) : replacement).split("\n");
  const next = [...lines];
  for (const start of [...starts].reverse()) next.splice(start, target.length, ...newLines);
  const index = lines.slice(0, starts[0]).join("\n").length + (starts[0] ? 1 : 0);
  return done(next.join("\n"), starts.length, index, true);
}

/** Applies edits in order; all or nothing. */
export function applyEdits(content: string, edits: Edit[]) {
  let current = content;
  const applied: Array<{ line: number; replacements: number; fuzzy: boolean }> = [];
  for (const [index, edit] of edits.entries()) {
    const result = applyEdit(current, edit);
    if (!result.ok) return { ...result, index };
    current = result.content;
    applied.push({ line: result.line, replacements: result.replacements, fuzzy: result.fuzzy });
  }
  return { ok: true as const, content: current, applied };
}
