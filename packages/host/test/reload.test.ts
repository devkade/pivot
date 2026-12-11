import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Models } from "@earendil-works/pi-ai";
import type { LiveSettings } from "@pivot/core";
import fc from "fast-check";
import { loadPivotConfig } from "../src/config.ts";
import { liveOf, reloadLive } from "../src/reload.ts";

const KNOWN = new Set(["p/a", "p/b"]);
const models = {
  getModel: (provider: string, id: string) => (KNOWN.has(`${provider}/${id}`) ? {} : undefined),
  getAuth: async (provider: string) => (provider === "p" ? {} : undefined),
} as unknown as Models;

const file = (over: Record<string, unknown> = {}, models: object = { main: { provider: "p", model: "a" }, executor: { provider: "p", model: "a" } }) =>
  JSON.stringify({ version: 1, instance: "t", models, extensions: {}, ...over });

async function setup(body: (ctx: { path: string; applied: LiveSettings[]; lines: string[]; reload: () => Promise<boolean> }) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "pivot-reload-"));
  try {
    const path = join(dir, "config.json");
    await writeFile(path, file());
    const startedRoot = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    const applied: LiveSettings[] = [];
    const lines: string[] = [];
    await body({ path, applied, lines, reload: () => reloadLive({ path, startedRoot, models, apply: async (live) => void applied.push(live), log: (l) => void lines.push(l) }) });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("a reload applies new models, thinking level and maxTurns", async () => {
  await setup(async ({ path, applied, lines, reload }) => {
    await writeFile(path, file({ executors: { builtin: { maxTurns: 200 } } }, { main: { provider: "p", model: "b" }, executor: { provider: "p", model: "b" }, thinkingLevel: "high" }));
    assert.equal(await reload(), true);
    assert.deepEqual(applied, [{ mainModel: { provider: "p", modelId: "b" }, executorModel: { provider: "p", modelId: "b" }, thinkingLevel: "high", executorThinkingLevel: "high", maxTurns: 200 }]);
    assert.match(lines.join("\n"), /reload applied main=p\/b executor=p\/b thinking=high maxTurns=200/);
  });
});

test("an Executor level of its own reaches a reload without touching Main's", async () => {
  await setup(async ({ path, applied, lines, reload }) => {
    await writeFile(path, file({}, { main: { provider: "p", model: "a" }, executor: { provider: "p", model: "a", thinkingLevel: "xhigh" }, thinkingLevel: "low" }));
    assert.equal(await reload(), true);
    assert.equal((applied.at(-1) as { executorThinkingLevel?: string } | undefined)?.executorThinkingLevel, "xhigh");
    assert.equal(applied.at(-1)?.thinkingLevel, "low");
    assert.match(lines.join("\n"), /thinking=low/);
  });
});

test("a broken file changes nothing", async () => {
  await setup(async ({ path, applied, lines, reload }) => {
    await writeFile(path, "{ not json");
    assert.equal(await reload(), false);
    await writeFile(path, file({}, { main: { provider: "p", model: "a" } }));
    assert.equal(await reload(), false);
    assert.deepEqual(applied, []);
    assert.match(lines.join("\n"), /reload rejected, nothing changed/);
  });
});

test("a model the running Pivot does not know, or without a credential, is rejected", async () => {
  await setup(async ({ path, applied, lines, reload }) => {
    await writeFile(path, file({}, { main: { provider: "p", model: "new" }, executor: { provider: "p", model: "a" } }));
    assert.equal(await reload(), false);
    await writeFile(path, file({}, { main: { provider: "p", model: "a" }, executor: { provider: "q", model: "a" } }));
    assert.equal(await reload(), false);
    assert.deepEqual(applied, []);
    assert.match(lines.join("\n"), /Pi's models\.json is read only at start/);
  });
});

test("keys only a restart applies are named, and the live part is still applied", async () => {
  await setup(async ({ path, applied, lines, reload }) => {
    await writeFile(path, file({ server: { enabled: false }, instance: "t2" }));
    assert.equal(await reload(), true);
    assert.equal(applied.length, 1);
    assert.match(lines.join("\n"), /only a restart applies them: (server, instance|instance, server)/);
  });
});

test("a changed runtime block is reported as needing a restart", async () => {
  await setup(async ({ path, applied, lines, reload }) => {
    await writeFile(path, file({ runtime: { restartLimit: 3, compaction: { enabled: false } } }));
    assert.equal(await reload(), true);
    assert.match(lines.join("\n"), /only a restart applies them: runtime/);
    assert.deepEqual(applied.map((live) => live.maxTurns), [null]);
  });
});

test("b89fa614: reloads and fresh loads agree when a turn limit is changed or removed", async () => {
  const limit = fc.integer({ min: 1, max: 10000 });
  const edits = fc.record({
    main: fc.constantFrom("a", "b"),
    executor: fc.constantFrom("a", "b"),
    thinkingLevel: fc.constantFrom("low", "off", "high", undefined),
    maxTurns: fc.option(limit, { nil: undefined }),
  });
  await fc.assert(
    fc.asyncProperty(limit, fc.array(edits, { maxLength: 4 }), async (initial, subsequent) => {
      await setup(async ({ path, applied, reload }) => {
        let effective: number | null = null;
        const changes = [
          { main: "a", executor: "a", thinkingLevel: undefined, maxTurns: initial },
          ...subsequent,
          { main: "b", executor: "a", thinkingLevel: undefined, maxTurns: undefined },
        ];
        for (const { main, executor, thinkingLevel, maxTurns } of changes) {
          await writeFile(path, file(
            maxTurns === undefined ? {} : { executors: { builtin: { maxTurns } } },
            { main: { provider: "p", model: main }, executor: { provider: "p", model: executor }, thinkingLevel },
          ));
          const fresh = await loadPivotConfig({ path });
          assert.equal(await reload(), true);
          const live = applied.at(-1)!;
          if (live.maxTurns !== undefined) effective = live.maxTurns;
          assert.equal(effective, maxTurns ?? null);
          assert.deepEqual(live, liveOf(fresh.models, fresh.builtin?.maxTurns));
        }
      });
    }),
    { seed: 890614, numRuns: 40 },
  );
});
