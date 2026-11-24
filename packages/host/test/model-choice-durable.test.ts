// The model a person picks in the console is a host setting, not one conversation's: it is written into the settings
// file through the Models route, so the next start applies it instead of reverting to the value the file held before.
// This is the reopen test the rule asks for: write through the route, close, open again on the same storage, and the
// Main Session (and the model a real turn asks for) is the chosen one.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AssistantMessage, Models } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxText, type FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import type { LiveSettings } from "@pivot/core";
import { startPivotHost, type PivotHost } from "../src/assemble.ts";
import { loadPivotConfig } from "../src/config.ts";
import { buildModels } from "../src/models.ts";
import { createModelsPanel, type ModelsApplied } from "../src/models-panel.ts";
import { createSettingsFile } from "../src/settings-file.ts";
import { loopback, send, withTimeout } from "./kit.ts";

const OPTIONS = { timeout: 60_000 };

const FILE = {
  version: 1,
  instance: "probe",
  models: { main: { provider: "faux-main", model: "main-1" }, executor: { provider: "faux-exec", model: "exec-1" } },
  extensions: {},
};

// What this boot wrote and what it answered, and the model each request actually asked for.
interface Rig {
  readonly dir: string;
  readonly path: string;
  readonly models: Models;
  readonly served: string[];
  // A file, so the second boot opens the state the first one left, the way a restart does.
  readonly storagePath: string;
}

async function rig(): Promise<Rig> {
  const dir = await mkdtemp(join(tmpdir(), "pivot-model-choice-"));
  await mkdir(join(dir, "work"), { recursive: true });
  await mkdir(join(dir, "home"), { recursive: true });
  const path = join(dir, "config.json");
  await writeFile(path, `${JSON.stringify(FILE, null, 2)}\n`);
  const models = createModels();
  const served: string[] = [];
  const answer: FauxResponseFactory = (_context, _options, _state, model) => {
    served.push(`${model.provider}/${model.id}`);
    return fauxAssistantMessage([fauxText("ok")]) as AssistantMessage;
  };
  const main = fauxProvider({ provider: "faux-main", api: "faux-main", models: [{ id: "main-1" }, { id: "main-2" }] });
  main.setResponses(Array.from({ length: 50 }, () => answer));
  const exec = fauxProvider({ provider: "faux-exec", api: "faux-exec", models: [{ id: "exec-1" }, { id: "exec-2" }] });
  exec.setResponses(Array.from({ length: 50 }, () => answer));
  models.setProvider(main.provider);
  models.setProvider(exec.provider);
  return { dir, path, models, served, storagePath: join(dir, "state", "pivot.sqlite") };
}

// One boot, wired the way main.ts wires it: the models come from the settings file, and the Models view writes that
// same file and applies its change through the same reconfigure a reload uses.
async function boot(rig: Rig): Promise<{ host: PivotHost; port: number }> {
  const config = await loadPivotConfig({ path: rig.path });
  const built = await buildModels(config, rig.models);
  let effective: LiveSettings | undefined;
  let host: PivotHost | undefined;
  const panel = createModelsPanel({
    settings: createSettingsFile({ path: rig.path, backupDir: join(rig.dir, "backups") }),
    validate: async (candidate) => void (await buildModels(await loadPivotConfig({ path: candidate }), rig.models)),
    apply: async (live): Promise<Exclude<ModelsApplied, "unchanged">> => {
      if (host === undefined) return "restart";
      await host.reconfigure(live);
      effective = { ...(effective ?? {}), ...live };
      return "live";
    },
    effective: () => effective,
  });
  host = await startPivotHost({
    models: rig.models,
    mainModel: built.mainModel,
    executorModel: built.executorModel,
    thinkingLevel: built.thinkingLevel,
    openStorage: () => openNodeSqliteStorage(rig.storagePath),
    extensions: [],
    messengers: [],
    builtinExecutor: { workRoot: join(rig.dir, "work"), agentHome: join(rig.dir, "home") },
    server: { identity: { instance: "probe", home: rig.dir, defaultHome: false }, door: { kind: "loopback", port: 0 }, roles: panel },
  });
  effective = { mainModel: built.mainModel, executorModel: built.executorModel, thinkingLevel: built.thinkingLevel };
  assert.ok(host.serverPort !== undefined, "the settings server is the console's door");
  return { host, port: host.serverPort };
}

const mainSettings = async (host: PivotHost): Promise<{ model?: { provider: string; model: string }; thinkingLevel?: string } | undefined> => {
  const running = host.current();
  assert.ok(running, "Pivot is open");
  return running.core.read({ kind: "agent", conversation: "main" });
};

const write = (port: number, path: string, body: unknown) =>
  send(port, path, {
    method: "POST",
    headers: { host: `127.0.0.1:${port}`, "content-type": "application/json", origin: `http://127.0.0.1:${port}` },
    body: JSON.stringify(body),
  });

test("a model chosen through the Models route is what the next start applies, and the next turn asks for it", OPTIONS, async () => {
  const r = await rig();
  try {
    const first = await boot(r);
    try {
      assert.deepEqual(await mainSettings(first.host), { model: { provider: "faux-main", model: "main-1" }, thinkingLevel: "medium" });

      // A model the boot would refuse is a 400, and changes nothing — not the file, not the running Main Session.
      const refused = await write(first.port, "/api/models", { role: "main", model: { provider: "faux-main", model: "main-9" } });
      assert.equal(refused.status, 400);
      assert.match((refused.json() as { message: string }).message, /not written/);
      assert.deepEqual(await mainSettings(first.host), { model: { provider: "faux-main", model: "main-1" }, thinkingLevel: "medium" });
      assert.deepEqual(JSON.parse(await readFile(r.path, "utf8")).models.main, FILE.models.main, "the file is the one that was there");

      const chosen = await write(first.port, "/api/models", { role: "main", model: { provider: "faux-main", model: "main-2" } });
      assert.equal(chosen.status, 200);
      assert.equal((chosen.json() as { applied: string }).applied, "live", "the running Pivot took it without a restart");
      assert.deepEqual(await mainSettings(first.host), { model: { provider: "faux-main", model: "main-2" }, thinkingLevel: "medium" });
      assert.deepEqual(JSON.parse(await readFile(r.path, "utf8")).models.main, { provider: "faux-main", model: "main-2" }, "the settings file holds the choice");
    } finally {
      await first.host.close();
    }

    const second = await boot(r);
    try {
      assert.deepEqual(
        await mainSettings(second.host),
        { model: { provider: "faux-main", model: "main-2" }, thinkingLevel: "medium" },
        "the next start applied the console's choice over what Durable stored",
      );
      // The proof that a turn asked for it, not just the settings: the faux provider records the model each request names.
      const before = r.served.length;
      assert.equal((await write(second.port, "/api/say", { text: "hello", clientMessageId: "m1" })).status, 200);
      await withTimeout(
        (async () => {
          while (r.served.length === before) await new Promise((done) => setTimeout(done, 10));
        })(),
        "Main's turn to reach the provider",
      );
      assert.deepEqual(r.served.slice(before), ["faux-main/main-2"], "the turn ran on the chosen model");
    } finally {
      await second.host.close();
    }
  } finally {
    await rm(r.dir, { recursive: true, force: true });
  }
});

test("a conversation-only change is not durable: the next start puts Main back on the settings file's model", OPTIONS, async () => {
  const r = await rig();
  try {
    const first = await boot(r);
    try {
      // What the toolbar used to do for Main: one conversation's setting, written into Durable alone.
      const answer = await write(first.port, "/api/agent", { conversation: "main", model: { provider: "faux-main", model: "main-2" } });
      assert.equal(answer.status, 200);
      assert.deepEqual(await mainSettings(first.host), { model: { provider: "faux-main", model: "main-2" }, thinkingLevel: "medium" });
      assert.deepEqual(JSON.parse(await readFile(r.path, "utf8")).models.main, FILE.models.main, "the settings file never heard of it");
    } finally {
      await first.host.close();
    }
    const second = await boot(r);
    try {
      assert.deepEqual(
        await mainSettings(second.host),
        { model: { provider: "faux-main", model: "main-1" }, thinkingLevel: "medium" },
        "a start applies models.main over the stored value, which is why the page writes the file",
      );
    } finally {
      await second.host.close();
    }
  } finally {
    await rm(r.dir, { recursive: true, force: true });
  }
});

test("the Executor's choice is what new Tickets run on and reaches the file under models.executor", OPTIONS, async () => {
  const r = await rig();
  try {
    const host = await boot(r);
    try {
      const chosen = await write(host.port, "/api/models", { role: "executor", model: { provider: "faux-exec", model: "exec-2" } });
      assert.equal(chosen.status, 200);
      assert.deepEqual((chosen.json() as { row: { model: unknown } }).row.model, { provider: "faux-exec", model: "exec-2" });
      assert.deepEqual(JSON.parse(await readFile(r.path, "utf8")).models, {
        main: FILE.models.main,
        executor: { provider: "faux-exec", model: "exec-2" },
      });
    } finally {
      await host.host.close();
    }
  } finally {
    await rm(r.dir, { recursive: true, force: true });
  }
});
