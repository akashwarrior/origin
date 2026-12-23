import { expect, it } from "vitest";

import { repairToolInput } from "@/ai/tool-input-repair";

it("turns a single top-level edit into an edits list", () => {
  const repaired = repairToolInput(JSON.stringify({ path: "/w/a.ts", oldString: "a", newString: "b" }), {
    path: {},
    edits: {},
  });
  expect(JSON.parse(repaired!)).toEqual({
    path: "/w/a.ts",
    edits: [{ oldString: "a", newString: "b", replaceAll: false }],
  });
});

it("leaves valid input alone and drops unknown keys", () => {
  expect(repairToolInput(JSON.stringify({ path: "/w/a.ts", edits: [] }), { path: {}, edits: {} })).toBeNull();
  expect(JSON.parse(repairToolInput(JSON.stringify({ path: "p", extra: 1 }), { path: {} })!)).toEqual({
    path: "p",
  });
});

it("unwraps a list sent as a string even when its code has raw line breaks", () => {
  // Valid JSON except for the raw line breaks inside the strings, as models send it.
  const edits = JSON.stringify([
    {
      oldString: 'cur.execute(f"SELECT")\n    return x',
      newString: 'cur.execute("SELECT ?", (a,))\n    return x',
    },
  ]).replaceAll("\\n", "\n");
  expect(edits).toContain("\n    return x");
  const repaired = repairToolInput(JSON.stringify({ path: "/w/a.py", edits }), { path: {}, edits: {} });
  expect(JSON.parse(repaired!).edits[0].oldString).toBe('cur.execute(f"SELECT")\n    return x');
});

it("clamps a number past its limit", () => {
  expect(
    JSON.parse(
      repairToolInput(JSON.stringify({ pattern: "x", context: 15 }), {
        pattern: {},
        context: { maximum: 10, minimum: 0 },
      })!,
    ),
  ).toEqual({ pattern: "x", context: 10 });
});

it("escapes raw control characters in top-level tool arguments", () => {
  const raw = '{"path":"/w/a.ts","content":"line 1\nline 2\tindented"}';
  expect(JSON.parse(repairToolInput(raw, { path: {}, content: {} })!)).toEqual({
    path: "/w/a.ts",
    content: "line 1\nline 2\tindented",
  });
});
