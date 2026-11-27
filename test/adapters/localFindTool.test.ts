import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { createLocalFindTool } from "../../src/adapters/pi/localFindTool.js";

function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

it("cancels directory traversal before any matches without interrupting another find call", async () => {
  const started = latch();
  const secondStarted = latch();
  const visit = latch();
  const stopped = latch();
  let keptTraversing = false;
  const cwd = tmpdir();
  const tool = createLocalFindTool(cwd, async function* (pattern, { exclude }) {
    if (pattern.endsWith("missing.txt")) {
      try {
        started.resolve();
        await visit.promise;
        exclude("synthetic-directory-without-matches");
        keptTraversing = true;
      } finally {
        stopped.resolve();
      }
    } else {
      secondStarted.resolve();
      await visit.promise;
      exclude("synthetic-matching-directory");
      yield "match.txt";
    }
  });
  const context = { cwd } as Parameters<typeof tool.execute>[4];
  const controller = new AbortController();
  const interrupted = expect(tool.execute("first", { pattern: "missing.txt" }, controller.signal, undefined, context))
    .rejects.toThrow("Operation aborted");
  const other = tool.execute("second", { pattern: "match.txt" }, undefined, undefined, context);
  await Promise.all([started.promise, secondStarted.promise]);
  controller.abort();
  visit.resolve();
  await interrupted;
  await stopped.promise;
  expect(keptTraversing).toBe(false);
  const [matches, diagnostics] = (await other).content;
  expect(matches).toEqual({ type: "text", text: "match.txt" });
  expect(diagnostics?.type).toBe("text");
  if (diagnostics?.type !== "text") throw new Error("missing search diagnostics");
  expect(JSON.parse(diagnostics.text)).toEqual({
    directory: cwd, matched: true, limited: false, elapsed_ms: expect.any(Number), first_match_ms: expect.any(Number),
  });
});

it("distinguishes a search without matches from a limited result", async () => {
  const cwd = tmpdir();
  const tool = createLocalFindTool(cwd, async function* (pattern) {
    if (pattern.endsWith("*.pdf")) {
      yield "first.pdf";
      yield "second.pdf";
    }
  });
  const context = { cwd } as Parameters<typeof tool.execute>[4];
  const run = async (pattern: string) => {
    const [matches, diagnostics] = (await tool.execute("search", { pattern, limit: 1 }, undefined, undefined, context)).content;
    if (matches?.type !== "text" || diagnostics?.type !== "text") throw new Error("missing search results");
    return { matches: matches.text, diagnostics: JSON.parse(diagnostics.text) };
  };
  const missing = await run("*missing*");
  expect(missing.matches).toBe("No files found matching pattern");
  expect(missing.diagnostics).toEqual({ directory: cwd, matched: false, limited: false, elapsed_ms: expect.any(Number) });
  const limited = await run("*.pdf");
  expect(limited.matches).toBe("first.pdf\n\n[1 results limit reached]");
  expect(limited.diagnostics).toEqual({
    directory: cwd, matched: true, limited: true, elapsed_ms: expect.any(Number), first_match_ms: expect.any(Number),
  });
});

it("ends an exploratory search at its budget and keeps candidates already found", async () => {
  const cwd = tmpdir();
  let now = 0;
  let completed = false;
  const tool = createLocalFindTool(cwd, async function* (pattern, { exclude }) {
    try {
      if (pattern.endsWith("known.pdf")) yield "known.pdf";
      now += 51;
      exclude("an-unsearched-directory");
      yield "past-budget.pdf";
    } finally {
      completed = true;
    }
  }, () => now);
  const context = { cwd } as Parameters<typeof tool.execute>[4];
  const search = async (pattern: string) => {
    completed = false;
    const [matches, diagnostics] = (await tool.execute("budget", { pattern, budget_ms: 50 }, undefined, undefined, context)).content;
    if (matches?.type !== "text" || diagnostics?.type !== "text") throw new Error("missing search results");
    expect(completed).toBe(true);
    return { matches: matches.text, diagnostics: JSON.parse(diagnostics.text) };
  };
  const partial = await search("known.pdf");
  expect(partial.matches).toBe("known.pdf");
  expect(partial.diagnostics).toEqual({
    directory: cwd, matched: true, limited: true, elapsed_ms: 51, first_match_ms: 0, stop_reason: "time_budget",
  });
  const noMatchYet = await search("missing.pdf");
  expect(noMatchYet.matches).toContain("only partially searched");
  expect(noMatchYet.diagnostics).toEqual({
    directory: cwd, matched: false, limited: true, elapsed_ms: 51, stop_reason: "time_budget",
  });
});
