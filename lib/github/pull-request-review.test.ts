import { getSingularPatch } from "@pierre/diffs";
import { describe, expect, it } from "vitest";

import {
  buildFileTree,
  enrichWithContents,
  flattenVisibleFileTree,
  isLargeOrGeneratedFile,
  parseCommentSegments,
  parsePullRequestInput,
  patchLineText,
  toGitPatch,
  type PullRequestFile,
} from "@/lib/github/pull-request-review";
import { graphPullState, isOpenPull, restPullState } from "./pull-state";

it("uses the same lifecycle for GitHub search, session sync and REST review details", () => {
  for (const state of ["OPEN", "DRAFT", "CLOSED", "MERGED"] as const) {
    const active = state === "OPEN" || state === "DRAFT";
    const draft = state !== "OPEN";
    expect(isOpenPull(state)).toBe(active);
    expect(graphPullState({ state: state === "DRAFT" ? "OPEN" : state, isDraft: draft })).toBe(state);
    expect(
      restPullState({
        state: active ? "open" : "closed",
        draft,
        merged_at: state === "MERGED" ? "2026-12-01T00:00:00Z" : null,
      }),
    ).toBe(state);
  }
});

describe("parsePullRequestInput", () => {
  it("parses GitHub PR URLs with or without protocol or subpaths", () => {
    expect(parsePullRequestInput("https://github.com/acme/web/pull/42")).toEqual({
      owner: "acme",
      repo: "web",
      number: 42,
    });
    expect(parsePullRequestInput("github.com/acme/web/pull/42/files#diff-123")).toEqual({
      owner: "acme",
      repo: "web",
      number: 42,
    });
    expect(parsePullRequestInput("acme/web#42")).toEqual({ owner: "acme", repo: "web", number: 42 });
    expect(parsePullRequestInput("acme/web/pull/42")).toEqual({ owner: "acme", repo: "web", number: 42 });
  });

  it("rejects invalid inputs", () => {
    expect(parsePullRequestInput("")).toBeNull();
    expect(parsePullRequestInput("https://github.com/acme/web/issues/42")).toBeNull();
    expect(parsePullRequestInput("https://github.com/acme/web/pull/0")).toBeNull();
    expect(parsePullRequestInput("not a pr")).toBeNull();
  });
});

describe("patchLineText & enrichWithContents", () => {
  const file: PullRequestFile = {
    path: "src/app.ts",
    previousPath: null,
    sha: "abc1234",
    status: "modified",
    additions: 1,
    deletions: 1,
    changes: 2,
    renderability: "patch",
    githubUrl: "https://github.com/acme/web/blob/abc1234/src/app.ts",
  };
  const patch = "@@ -3,3 +3,3 @@\n line3\n-old4\n+new4\n line5";

  it("extracts new-side line text from a unified patch", () => {
    expect(patchLineText(patch, 3, 5)).toEqual(["line3", "new4", "line5"]);
    expect(patchLineText(patch, 4, 4)).toEqual(["new4"]);
  });

  it("enriches partial diff metadata with full file contents for context expansion", () => {
    const partial = getSingularPatch(toGitPatch(file, patch));
    const full = ["line1", "line2", "line3", "new4", "line5", "line6"].join("\n") + "\n";
    const enriched = enrichWithContents(partial, full);
    expect(enriched.isPartial).toBe(false);
    expect(enriched.additionLines).toHaveLength(6);
    expect(enriched.deletionLines).toEqual(["line1\n", "line2\n", "line3\n", "old4\n", "line5\n", "line6\n"]);
    expect(enrichWithContents(partial, full)).toBe(enriched);
  });
});

describe("parseCommentSegments", () => {
  it("splits markdown prose and suggestion fenced blocks", () => {
    const body = "Rename this variable:\n```suggestion\nconst total = sum(items);\n```\nThanks!";
    expect(parseCommentSegments(body)).toEqual([
      { type: "markdown", text: "Rename this variable:" },
      { type: "suggestion", lines: ["const total = sum(items);"] },
      { type: "markdown", text: "Thanks!" },
    ]);
  });
});

describe("isLargeOrGeneratedFile", () => {
  const base: PullRequestFile = {
    path: "src/index.ts",
    previousPath: null,
    sha: "abc",
    status: "modified",
    additions: 5,
    deletions: 2,
    changes: 7,
    renderability: "patch",
    githubUrl: "https://github.com/acme/web/pull/1/files",
  };

  it("flags lockfiles, minified assets, and large diffs for auto-collapse", () => {
    expect(isLargeOrGeneratedFile(base, "short")).toBe(false);
    expect(isLargeOrGeneratedFile({ ...base, path: "pnpm-lock.yaml" }, "short")).toBe(true);
    expect(isLargeOrGeneratedFile({ ...base, path: "dist/bundle.min.js" }, "short")).toBe(true);
    expect(isLargeOrGeneratedFile({ ...base, changes: 500 }, "short")).toBe(true);
    expect(isLargeOrGeneratedFile(base, "x".repeat(30_000))).toBe(true);
  });
});

describe("buildFileTree", () => {
  const mkFile = (path: string): PullRequestFile => ({
    path,
    previousPath: null,
    sha: "abc",
    status: "modified",
    additions: 1,
    deletions: 0,
    changes: 1,
    renderability: "patch",
    githubUrl: `https://github.com/acme/web/blob/abc/${path}`,
  });

  it("compacts single-child folder chains and sorts directories before files", () => {
    const tree = buildFileTree([
      mkFile("README.md"),
      mkFile("src/components/review/tree.tsx"),
      mkFile("src/components/review/diff.tsx"),
    ]);
    expect(tree).toHaveLength(2);
    expect(tree[0]).toMatchObject({
      type: "directory",
      label: "src/components/review",
      fileCount: 2,
      depth: 0,
    });
    expect(tree[1]).toMatchObject({ type: "file", name: "README.md", depth: 0 });

    expect(flattenVisibleFileTree(tree, new Set(), false)).toHaveLength(4);
    expect(flattenVisibleFileTree(tree, new Set(["src/components/review"]), false)).toHaveLength(2);
    expect(flattenVisibleFileTree(tree, new Set(["src/components/review"]), true)).toHaveLength(4);
  });
});
