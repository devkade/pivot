// #77: Removing a turn limit from the live config restores the default for new Assignments.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import type { PivotProbe } from "@pivot/core";
import { definePivotExtensionFacet } from "@pivot/extension-api/chord";
import { createFakeMessenger } from "@pivot/extension-api/testing";
import { startPivotHost, workDirEnv } from "../src/assemble.ts";
import { reloadLive } from "../src/reload.ts";
import { call, fauxModels, parseTrigger, say, scripted } from "./kit.ts";

const config = {
  version: 1,
  instance: "test",
  models: { main: { provider: "faux-main", model: "main-1" }, executor: { provider: "faux-exec", model: "exec-1" } },
  extensions: {},
  executors: { builtin: {} },
};

async function openHost(dir: string) {
  const main = scripted(({ text }) => {
    const trigger = parseTrigger(text);
    return trigger ? call("create_ticket", { triggerRef: trigger.ref, brief: "do the thing" }) : say("done");
  });
  const modelConfig = fauxModels(main);
  const messenger = createFakeMessenger();
  const tickets: string[] = [];
  let probe!: PivotProbe;
  const host = await startPivotHost({
    ...modelConfig,
    openStorage: async () => new MemoryStorage(),
    extensions: [{ name: "@pivot/test-messenger", facet: definePivotExtensionFacet(messenger, { entryId: messenger.name }) }],
    messengers: [messenger.name],
    builtinExecutor: { workRoot: join(dir, "work"), agentHome: join(dir, "home") },
    env: workDirEnv,
    testHooks: { onOpen: (opened) => void (probe = opened) },
    onEvent: (event) => {
      if (event.kind === "ticket-opened") tickets.push(event.ticketId);
    },
  });
  const turnCap = async (text: string) => {
    const index = tickets.length;
    await messenger.emit({ text });
    await probe.mainIdle();
    const ticketId = tickets[index];
    assert.ok(ticketId, `no new Ticket for ${text}`);
    return (await probe.executorSettings(ticketId)).maxTurns;
  };
  return { host, models: modelConfig.models, turnCap };
}

test("deleting maxTurns after setting it restores the built-in default (no turn limit) without a restart", { timeout: 30_000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-reload-max-turns-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "config.json");
  await writeFile(path, JSON.stringify(config));
  const startedRoot = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
  const { host, models, turnCap } = await openHost(dir);
  try {
    const lines: string[] = [];
    const reload = () => reloadLive({ path, startedRoot, models, apply: host.reconfigure, log: (line) => void lines.push(line) });
    const baseline = await turnCap("baseline");
    assert.equal(baseline, undefined, "the built-in Executor has no turn limit unless executors.builtin.maxTurns sets one (#41, #700)");
    await writeFile(path, JSON.stringify({ ...config, executors: { builtin: { maxTurns: 25 } } }));
    assert.equal(await reload(), true, lines.join("\n"));
    assert.equal(await turnCap("with override"), 25);
    await writeFile(path, JSON.stringify(config));
    assert.equal(await reload(), true, lines.join("\n"));
    assert.equal(await turnCap("after deletion"), baseline);
    assert.match(lines.at(-1) ?? "", /maxTurns=default$/);
    assert.doesNotMatch(lines.join("\n"), /only a restart applies/);
  } finally {
    await host.close();
  }
});
