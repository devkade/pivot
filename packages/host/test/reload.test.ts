import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Models } from "@earendil-works/pi-ai";
import type { LiveSettings } from "@pivot/core";
import { readConfigRoot } from "../src/config.ts";
import { reloadLive } from "../src/reload.ts";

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
    const startedRoot = await readConfigRoot(path);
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
    assert.deepEqual(applied, [{ mainModel: { provider: "p", modelId: "b" }, executorModel: { provider: "p", modelId: "b" }, thinkingLevel: "high", maxTurns: 200 }]);
    assert.match(lines.join("\n"), /reload applied main=p\/b executor=p\/b thinking=high maxTurns=200/);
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
    await writeFile(path, file({ operator: { enabled: false }, instance: "t2" }));
    assert.equal(await reload(), true);
    assert.equal(applied.length, 1);
    assert.match(lines.join("\n"), /only a restart applies them: (operator, instance|instance, operator)/);
  });
});

test("a changed runtime block is reported as needing a restart, and applies nothing live", async () => {
  await setup(async ({ path, applied, lines, reload }) => {
    await writeFile(path, file({ runtime: { restartLimit: 3, compaction: { enabled: false } } }));
    await reload();
    assert.match(lines.join("\n"), /only a restart applies them: runtime/);
    assert.equal(applied.every((live) => live.maxTurns === undefined), true);
  });
});

test("a changed console block asks for no Pivot restart: only the console reads it", async () => {
  await setup(async ({ path, lines, reload }) => {
    await writeFile(path, file({ console: { port: 4790, tailscale: { enabled: true } } }));
    await reload();
    assert.doesNotMatch(lines.join("\n"), /only a restart applies them/);
  });
});
