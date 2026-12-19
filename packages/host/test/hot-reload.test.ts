import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import type { AssistantMessage, Message, Models } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import type { PivotProbe } from "@pivot/core";
import { definePivotExtensionFacet } from "@pivot/extension-api/chord";
import { createFakeMessenger, waitUntil } from "@pivot/extension-api/testing";
import { startPivotHost, workDirEnv, type PivotHost } from "../src/assemble.ts";
import { systemTimeZone, type PromptSource } from "../src/config.ts";
import { startHotReload, type HotReload } from "../src/hot-reload.ts";
import { liveOf } from "../src/reload.ts";
import { loadPromptsFromConfig } from "../src/prompts.ts";
import { createSettingsFile } from "../src/settings-file.ts";
import { call, fakeWatches, parseTrigger, say, type FakeWatches } from "./kit.ts";

const OPTIONS = { timeout: 60_000 };
const root = await mkdtemp(join(tmpdir(), "pivot-hot-reload-"));
after(() => rm(root, { recursive: true, force: true }));

const configFile = (over: Record<string, unknown> = {}, model = "main-1") =>
  `${JSON.stringify(
    {
      version: 1,
      instance: "t",
      models: { main: { provider: "faux-main", model }, executor: { provider: "faux-exec", model: "exec-1" } },
      extensions: {},
      ...over,
    },
    null,
    2,
  )}\n`;

const until = (what: string, ready: () => boolean | Promise<boolean>): Promise<void> => waitUntil(ready, what, { pollMs: 20 });

interface World {
  readonly host: PivotHost;
  readonly hot: HotReload;
  readonly messenger: ReturnType<typeof createFakeMessenger>;
  // The directory watches, reported by the test: the platform gives no sign of when a new watch starts delivering.
  readonly watches: FakeWatches;
  readonly probe: () => PivotProbe;
  readonly mainCalls: number[];
  readonly tickets: string[];
  readonly lines: string[];
  readonly restarts: string[][];
  readonly configPath: string;
  readonly mainFile: string;
  readonly executorFile: string;
}

// One assembled host (the real core, a fake messenger, the built-in Executor) with the hot reload running over the
// files a person edits: the two AGENTS.md files and the settings file this home started from.
async function world(
  name: string,
  body: (world: World) => Promise<void>,
  { target, startupSave, standby = false }: { target?: string; startupSave?: string; standby?: boolean } = {},
): Promise<void> {
  const home = join(root, name);
  const botDir = join(home, "bot");
  const agentDir = join(home, "agent");
  await mkdir(botDir, { recursive: true });
  await mkdir(agentDir, { recursive: true });
  const configPath = join(botDir, "config.json");
  const mainFile = join(botDir, "AGENTS.md");
  const executorFile = join(agentDir, "AGENTS.md");
  await writeFile(target ?? configPath, configFile());
  if (target !== undefined) await symlink(target, configPath);
  await writeFile(mainFile, "MAIN BEFORE\n");
  await writeFile(executorFile, "EXEC BEFORE\n");

  const mainCalls: number[] = [];
  const tickets: string[] = [];
  const lines: string[] = [];
  const restarts: string[][] = [];
  const models = createModels();
  const mainFaux = fauxProvider({ provider: "faux-main", api: "faux-main", models: [{ id: "main-1" }, { id: "main-2" }] });
  const execFaux = fauxProvider({ provider: "faux-exec", api: "faux-exec", models: [{ id: "exec-1" }] });
  models.setProvider(mainFaux.provider);
  models.setProvider(execFaux.provider);
  const mainScript = async (context: { messages: readonly Message[] }): Promise<AssistantMessage> => {
    mainCalls.push(1);
    const last = context.messages.findLast((message) => (message.role as string) !== "system");
    const content = last?.content;
    const text = typeof content === "string" ? content : Array.isArray(content) ? content.map((part) => ("text" in part ? part.text : "")).join("") : "";
    const trigger = parseTrigger(text);
    return trigger ? call("create_ticket", { triggerRef: trigger.ref, brief: "do the thing" }) : say("done");
  };
  mainFaux.setResponses(Array.from({ length: 200 }, () => mainScript));
  execFaux.setResponses(Array.from({ length: 200 }, () => async () => say("working")));

  const config = { instance: "t", models: { main: { provider: "faux-main", model: "main-1" }, executor: { provider: "faux-exec", model: "exec-1" } }, input: { mode: "queue" as const } };
  // The file sets no `timeZone`, so the host starts on the machine's zone, as a reload of the same file reads it.
  const promptSource: PromptSource = { ...config, timeZone: systemTimeZone() };
  const prompts = await loadPromptsFromConfig(promptSource, { botDir, agentDir });
  const messenger = createFakeMessenger();
  let probe: PivotProbe | undefined;
  const host = await startPivotHost({
    openStorage: async () => new MemoryStorage(),
    models,
    mainModel: { provider: "faux-main", modelId: "main-1" },
    executorModel: { provider: "faux-exec", modelId: "exec-1" },
    extensions: [{ name: "@pivot/test-messenger", facet: definePivotExtensionFacet(messenger, { entryId: messenger.name }) }],
    messengers: [messenger.name],
    builtinExecutor: { workRoot: join(home, "work"), agentHome: join(home, "agent-home") },
    env: workDirEnv,
    mainPromptSuffix: prompts.main,
    executorPromptSuffix: prompts.executor,
    testHooks: { onOpen: (opened) => void (probe = opened) },
    onEvent: (event) => {
      if (event.kind === "ticket-opened") tickets.push(event.ticketId);
    },
  });
  // Pi has no credential for a faux provider, which a reload checks for; the registry is otherwise the running one.
  const checked = { getModel: models.getModel.bind(models), getAuth: async () => ({}) } as unknown as Models;
  const watches = fakeWatches();
  const startedRoot = JSON.parse(await readFile(configPath, "utf8")) as Record<string, unknown>;
  if (startupSave) await writeFile(configPath, startupSave);
  const hot = startHotReload({
    standby,
    configPath,
    botDir,
    agentDir,
    startedRoot,
    models: checked,
    prompts,
    promptSource,
    startedLive: liveOf(config.models, undefined, config.input.mode),
    reconfigure: (live) => host.reconfigure(live),
    restartNeeded: (keys) => void restarts.push([...keys]),
    log: (line) => void lines.push(line),
    applied: (what, now) => void lines.push(`applied ${what} main=${now.prompts.main.length} live=${now.live}`),
    watch: watches.watch,
  });
  try {
    await body({
      host,
      hot,
      messenger,
      watches,
      probe: () => probe!,
      mainCalls,
      tickets,
      lines,
      restarts,
      configPath,
      mainFile,
      executorFile,
    });
  } finally {
    await hot.close();
    await host.close();
  }
}

test("an edit to bot/AGENTS.md reaches Main without a restart, and Main keeps answering", OPTIONS, async () => {
  await world("main-prompt", async ({ messenger, mainCalls, probe, mainFile, lines, watches, configPath, executorFile }) => {
    // The wiring the fake replaces: each observer asked for the directory its file lives in.
    for (const file of [mainFile, executorFile, configPath]) {
      assert.ok(watches.watching().includes(dirname(file)), `${file} is watched where it lives`);
    }
    await messenger.emit({ text: "first please" });
    await until("Main's first model call", () => mainCalls.length > 0);
    assert.match((await probe().mainPrompt()) ?? "", /MAIN BEFORE/);

    await writeFile(mainFile, "MAIN AFTER\n");
    watches.report(mainFile);
    await until("the prompt reload", () => lines.some((line) => line.startsWith("pivot: prompt files changed")));
    // The Main Session's stored instructions are what Durable renders into every later request, so this is the text
    // Main's next turn carries. The faux provider's context does not expose the rendered system prompt.
    const now = (await probe().mainPrompt()) ?? "";
    assert.match(now, /MAIN AFTER/);
    assert.doesNotMatch(now, /MAIN BEFORE/);
    assert.match(lines.join("\n"), new RegExp(`${mainFile.replaceAll(".", "\\.")} \\(11 chars\\)`), "the line names the file and its size, never its content");
    assert.ok(lines.some((line) => line.startsWith("applied prompts")), "the applied change is handed on for its telemetry record");

    const before = mainCalls.length;
    await messenger.emit({ text: "second please" });
    await until("Main's next model call", () => mainCalls.length > before);
  });
});

test("an edit to agent/AGENTS.md reaches the next Ticket's Executor and leaves the running one as it is", OPTIONS, async () => {
  await world("executor-prompt", async ({ messenger, tickets, probe, executorFile, lines, watches }) => {
    await messenger.emit({ text: "first please" });
    await until("the first Ticket", () => tickets.length > 0);
    const first = tickets[0]!;
    await until("the first Executor conversation", async () => ((await probe().executorPrompt(first)) ?? "").includes("EXEC BEFORE"));

    await writeFile(executorFile, "EXEC AFTER\n");
    watches.report(executorFile);
    await until("the prompt reload", () => lines.some((line) => line.startsWith("pivot: prompt files changed")));

    await messenger.emit({ text: "second please" });
    await until("the second Ticket", () => tickets.length > 1);
    const second = tickets[1]!;
    await until("the second Executor conversation", async () => ((await probe().executorPrompt(second)) ?? "").includes("EXEC AFTER"));
    const stillRunning = (await probe().executorPrompt(first)) ?? "";
    assert.match(stillRunning, /EXEC BEFORE/, "the Executor conversation that already exists is not rewritten");
    assert.doesNotMatch(stillRunning, /EXEC AFTER/);
  });
});

test("a save before watch registration applies live settings and requests the required restart without another event", OPTIONS, async () => {
  await world("startup-save", async ({ hot, probe, restarts }) => {
    await hot.idle();
    assert.equal((await probe().mainSettings()).model, "faux-main/main-2");
    assert.deepEqual(restarts, [["instance"]]);
  }, { startupSave: configFile({ instance: "renamed" }, "main-2") });
});

test("a standby reconciles settings on activation even if an earlier event already settled", OPTIONS, async () => {
  await world("standby-save", async ({ hot, configPath, watches, probe, restarts }) => {
    await writeFile(configPath, configFile({ instance: "renamed" }, "main-2"));
    watches.report(configPath);
    await hot.idle();
    assert.equal((await probe().mainSettings()).model, "faux-main/main-1");
    assert.deepEqual(restarts, []);
    hot.activate();
    await hot.idle();
    assert.equal((await probe().mainSettings()).model, "faux-main/main-2");
    assert.deepEqual(restarts, [["instance"]]);
  }, { standby: true });
});

test("an unchanged settings file stays quiet at startup", OPTIONS, async () => {
  await world("startup-quiet", async ({ hot, lines, restarts }) => {
    await hot.idle();
    assert.deepEqual(lines, []);
    assert.deepEqual(restarts, []);
  });
});

test("an edit to config.json applies the live keys the way SIGHUP does", OPTIONS, async () => {
  await world("config-live", async ({ configPath, probe, lines, watches }) => {
    assert.equal((await probe().mainSettings()).model, "faux-main/main-1");
    await writeFile(configPath, configFile({ models: { main: { provider: "faux-main", model: "main-2" }, executor: { provider: "faux-exec", model: "exec-1" }, thinkingLevel: "high" } }));
    watches.report(configPath);
    await until("the settings reload", async () => (await probe().mainSettings()).model === "faux-main/main-2");
    assert.deepEqual(await probe().mainSettings(), { model: "faux-main/main-2", thinkingLevel: "high" });
    assert.equal(lines.filter((line) => line.startsWith("pivot: reload applied")).length, 1);
    assert.equal(lines.filter((line) => line.startsWith("applied settings")).length, 1);
  });
});

test("hot reload follows saves through a config symlink and follows the link when retargeted", OPTIONS, async () => {
  const first = join(root, "hot-first.json");
  // Its own directory, so following the link is shown by the watch moving, not only by the name it filters on.
  const second = join(root, "retargeted", "hot-second.json");
  await mkdir(join(root, "retargeted"), { recursive: true });
  await world("config-symlink", async ({ configPath, probe, hot, watches }) => {
    const file = createSettingsFile({ path: configPath, backupDir: join(configPath, "..", "state", "backups") });
    const save = (model: string) => file.exclusive(() => file.replace(JSON.parse(configFile({}, model)), async () => {}));
    const waitForModel = (model: string) => until(`the reload to ${model}`, async () => (await probe().mainSettings()).model === `faux-main/${model}`);
    // The observer follows the settings file through the link, so it watches the file the link resolves to; the writer
    // replaces that file, and that is the entry the platform reports.
    const reportSave = (file: string) => watches.report(realpathSync(file));
    await save("main-2");
    reportSave(first);
    await waitForModel("main-2");
    await hot.idle();
    assert.ok(watches.watching().includes(dirname(realpathSync(first))), "the file the link names is watched too");

    // Retargeting the link moves the new target onto the link's own name.
    await writeFile(second, configFile());
    await symlink(second, `${configPath}.next`);
    await rename(`${configPath}.next`, configPath);
    watches.report(configPath);
    await waitForModel("main-1");
    await hot.idle();
    assert.ok(watches.watching().includes(dirname(realpathSync(second))), "the watch moves to the directory the link now names");
    await save("main-2");
    reportSave(second);
    await waitForModel("main-2");
  }, { target: first });
});

test("a settings key only a new process applies asks for one, naming the keys", OPTIONS, async () => {
  await world("config-restart", async ({ configPath, restarts, watches }) => {
    await writeFile(configPath, configFile({ instance: "renamed" }));
    watches.report(configPath);
    await until("the restart request", () => restarts.length > 0);
    assert.deepEqual(restarts[0], ["instance"]);
  });
});

test("an invalid settings edit changes nothing and says so once", OPTIONS, async () => {
  await world("config-invalid", async ({ configPath, probe, lines, restarts, watches }) => {
    await writeFile(configPath, "{ not json");
    watches.report(configPath);
    await until("the rejection", () => lines.some((line) => line.startsWith("pivot: reload rejected")));
    assert.equal((await probe().mainSettings()).model, "faux-main/main-1");
    assert.deepEqual(restarts, []);
    assert.equal(lines.filter((line) => line.startsWith("pivot: reload rejected")).length, 1, "the half-written read is not reported twice");
  });
});

test("with nothing edited, the host keeps the prompts it started with and reconfigures nothing", OPTIONS, async () => {
  await world("quiet", async ({ hot, probe, lines, mainFile, watches }) => {
    const started = (await probe().mainPrompt()) ?? "";
    const registrations = watches.registrations();
    // A save that writes the same bytes: the text is unchanged, so nothing is applied and nothing is logged.
    await writeFile(mainFile, "MAIN BEFORE\n");
    watches.report(mainFile);
    // `idle()` covers the settle wait the save starts, so it returns after the load that save caused.
    await hot.idle();
    assert.ok(watches.registrations() > registrations, "the save reached a load, which re-arms the watches before it");
    assert.equal(await probe().mainPrompt(), started);
    assert.deepEqual(lines, []);
  });
});
