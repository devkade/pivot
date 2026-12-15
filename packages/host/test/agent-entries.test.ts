import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { defineExtension, defineTool as defineDurableTool, createRegistry, section } from "@earendil-works/pi-durable";
import { obj } from "@earendil-works/pi-schema";
import type { AgentAPI } from "@pivot/extension-api";
import { builtinExecutorExtension, builtinExecutorPrompt, createBuiltinExecutor } from "@pivot/core";
import { pivotExtension as discordExtension } from "@pivot/extension-messenger";
import { agentBundles, DEFAULT_AGENT_ENTRIES, withDefaultAgentEntries } from "../src/agent-entries.ts";
import { composeFromConfig } from "../src/compose.ts";
import { loadPivotConfig } from "../src/config.ts";

// The Executor's bundle as it stood before tools became entries, measured on commit 28a45a8 with the host's defaults
// (codemode on). `codemode` is the experiment's own extension, built inside the core and named last in the profile; its
// tool and section are pinned by packages/core/test/builtin-resources.test.ts, so only the profile line is checked here.
const BEFORE = {
  profile: ["pivot.core.builtin-executor"],
  tools: ["bash", "read", "write", "edit", "codemode"],
  // The core's bundle later gained pi's preamble, tool snippets and tool guidelines ahead of its self-check.
  sections: ["codemode", "skills", "preamble", "tools", "rules", "pivot-self-check"],
  // feat/executor-note first added a line to prompts/executor.md and then folded the note tool into progress, which left
  // that file as main has it; this snapshot is the prompt with no agent entry installed, measured rather than fixed.
  // Since then it gained the line sending file work to read, write and edit, and the line saying what a plan Ticket
  // reports (one table, no code), and the line saying the person reads the Executor's Report in their own language.
  // The Executor's substantive-note guidance is appended to the core prompt, independent of agent entries.
  // Then the self-check's last line moved a passing test, lint, typecheck or CI run into the Report's one `checks:`
  // line, so it is a precondition rather than verification.
  // The approved progress-report wording measures 2,722 characters; agent entries do not alter it.
  // The language line in prompts/executor.md now says where the language comes from (this Ticket's `Report language:`
  // line), so this snapshot moved with that wording: 2,873 characters. The authoritative pin is
  // packages/core/test/prompt-files.test.ts; this one only says agent entries leave the prompt alone.
  // #694: one appended line sends an Executor to `check_overlap` before it merges; the pin moved with it.
  promptSha256: "3fc7e3623b092fcbaaed863bdafcb73ac70b941e04f068349012c91e4a3b25f6",
};

const DEFAULT_EXECUTOR_TOOLS = BEFORE.tools;

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

const toolNamed = (name: string) =>
  defineDurableTool({ name, description: "d", parameters: obj({}), execute: async () => ({ output: [{ type: "text" as const, text: "" }] }) });

function agentOf(options: { readonly extension: string; readonly scope?: AgentAPI["scope"]; readonly tools?: readonly string[]; readonly sections?: readonly string[] }): AgentAPI {
  return {
    kind: "agent",
    scope: options.scope ?? "executor",
    durable: defineExtension({
      name: options.extension,
      tools: (options.tools ?? []).map(toolNamed),
      sections: (options.sections ?? []).map((key) => section(key, () => "")),
    }),
  };
}

test("an entry's Durable extension joins the bundle its scope names, in settings order", () => {
  const bundles = agentBundles(
    new Map([
      ["tool-bash", agentOf({ extension: "pivot.tool.bash", tools: ["bash"] })],
      ["main-notes", agentOf({ extension: "pivot.main.notes", scope: "main", sections: ["notes"] })],
      ["tool-grep", agentOf({ extension: "pivot.tool.grep", tools: ["grep"] })],
    ]),
  );
  assert.deepEqual(bundles, { main: ["pivot.main.notes"], executor: ["pivot.tool.bash", "pivot.tool.grep"] });
});

test("a tool name contributed twice is refused, naming both entries", () => {
  const agents = new Map([
    ["tool-bash", agentOf({ extension: "pivot.tool.bash", tools: ["bash"] })],
    ["shell", agentOf({ extension: "pivot.tool.shell", tools: ["bash"] })],
  ]);
  assert.throws(() => agentBundles(agents), {
    code: "invalid",
    message: 'extensions.shell: the tool "bash" is already contributed by extensions.tool-bash in executor',
  });
});

test("a prompt section contributed twice is refused too, and one entry may hold both a tool and a section", () => {
  const ok = new Map([["tool-read", agentOf({ extension: "pivot.tool.read", tools: ["read"], sections: ["images"] })]]);
  assert.deepEqual(agentBundles(ok).executor, ["pivot.tool.read"]);
  const clash = new Map([
    ["tool-read", agentOf({ extension: "pivot.tool.read", tools: ["read"], sections: ["images"] })],
    ["executor-images", agentOf({ extension: "pivot.images", sections: ["images"] })],
  ]);
  assert.throws(() => agentBundles(clash), {
    code: "invalid",
    message: 'extensions.executor-images: the prompt section "images" is already contributed by extensions.tool-read in executor',
  });
});

test("the host's default agent entries fill in only what the settings file left unnamed", () => {
  const empty = withDefaultAgentEntries({});
  assert.deepEqual(Object.keys(empty), Object.keys(DEFAULT_AGENT_ENTRIES));
  const off = withDefaultAgentEntries({ "tool-bash": { package: "@pivot/coding-tools", settings: {}, enabled: false } });
  assert.deepEqual(off["tool-bash"], { package: "@pivot/coding-tools", settings: {}, enabled: false }, "the file's own entry wins over the default");
});

async function deployment(extensions: Record<string, unknown> = {}): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "pivot-agent-off-"));
  const path = join(dir, "config.json");
  const choice = { provider: "prov", model: "mod" };
  await writeFile(path, JSON.stringify({ version: 1, instance: "inst", models: { main: choice, executor: choice }, extensions }));
  return path;
}

async function executorBundle(path: string): Promise<{ profile: readonly string[]; tools: string[]; sections: string[]; main: readonly string[] }> {
  const config = await loadPivotConfig({ path });
  const composed = composeFromConfig({ config, agentDir: "/agent" });
  const bundles = agentBundles(composed.agents);
  const options = { ...composed.builtinExecutor, ...(bundles.executor.length === 0 ? {} : { agentExtensions: bundles.executor }) };
  const registry = createRegistry();
  for (const agent of composed.agents.values()) registry.install(agent.durable);
  registry.install(builtinExecutorExtension());
  const profile = createBuiltinExecutor(options).agentProfile!({ ticketId: "t", brief: "b" } as never);
  const selected = new Set(profile.extensions);
  const snapshot = registry.snapshot();
  return {
    profile: profile.extensions,
    tools: snapshot.tools().filter((t) => selected.has(t.extension.name)).map((t) => t.tool.name),
    sections: snapshot.sections().filter((s) => selected.has(s.extension.name)).map((s) => s.section.key),
    main: bundles.main,
  };
}

test("the default entries give Main and the Executor the same tools, and keep the existing prompt", async () => {
  const bundle = await executorBundle(await deployment());
  assert.deepEqual(bundle.tools, DEFAULT_EXECUTOR_TOOLS);
  assert.deepEqual(bundle.sections, BEFORE.sections, "the same prompt sections, in the same order");
  // Main gets the same coding tools (agent-entries 02) but not the skills list: the skills entry serves the Executor
  // unless its settings name another scope, so Main's prompt does not carry one line per skill on every request.
  assert.deepEqual(bundle.main, ["pivot.tool.bash", "pivot.tool.read", "pivot.tool.write", "pivot.tool.edit", "codemode", "pivot.reply-policy"]);
  assert.equal(sha256(builtinExecutorPrompt()), BEFORE.promptSha256, "the Executor prompt is unchanged");
  assert.deepEqual(
    bundle.profile.filter((name) => !name.startsWith("pivot.tool.")),
    ["codemode", "pivot.skills", ...BEFORE.profile],
    "beyond the tool entries, the profile gained codemode and the skills entry, nothing else",
  );
  assert.deepEqual(bundle.profile, ["pivot.tool.bash", "pivot.tool.read", "pivot.tool.write", "pivot.tool.edit", "codemode", "pivot.skills", ...BEFORE.profile]);
});

test("a reply policy alias replaces the default even when disabled and accepts no settings", async () => {
  const entry = { package: "@pivot/reply-policy", settings: {} };
  for (const enabled of [true, false, true]) {
    const bundle = await executorBundle(await deployment({ reminders: { ...entry, enabled } }));
    assert.deepEqual(bundle.main.filter((name) => name === "pivot.reply-policy"), enabled ? ["pivot.reply-policy"] : []);
    assert.ok(!bundle.profile.includes("pivot.reply-policy"));
  }
  await assert.rejects(executorBundle(await deployment({ reminders: { ...entry, settings: { scope: "both" } } })), /reminders/);
});

test("the Discord entry contributes its history tool to Main through composition", async () => {
  const path = await deployment({ discord: { package: "@pivot/extension-messenger", settings: { botId: "test-bot", guildId: "1", channelId: "100" } } });
  const config = await loadPivotConfig({ path, importPackage: async () => ({ pivotExtension: discordExtension }) });
  const composed = composeFromConfig({ config, agentDir: "/agent" });
  const bundles = agentBundles(composed.agents);
  const registry = createRegistry();
  for (const agent of composed.agents.values()) registry.install(agent.durable);
  for (const [names, expected] of [[bundles.main, true], [bundles.executor, false]] as const) {
    const tools = registry.snapshot().tools().filter((entry) => names.includes(entry.extension.name)).map((entry) => entry.tool.name);
    assert.equal(tools.includes("discord_read_history_discord"), expected);
  }
  assert.ok(composed.channels.has("discord"));
  assert.ok(composed.triggers.has("discord"));
});

test("distinct Discord entries contribute their own history tools without blocking Main startup", async () => {
  const path = await deployment({
    north: { package: "@pivot/extension-messenger", settings: { botId: "north-bot", guildId: "1", channelId: "100" } },
    south: { package: "@pivot/extension-messenger", settings: { botId: "south-bot", guildId: "2", channelId: "200" } },
  });
  const config = await loadPivotConfig({ path, importPackage: async () => ({ pivotExtension: discordExtension }) });
  const composed = composeFromConfig({ config, agentDir: "/agent" });
  const bundles = agentBundles(composed.agents);
  const registry = createRegistry();
  for (const agent of composed.agents.values()) registry.install(agent.durable);
  const mainHistory = registry.snapshot().tools().filter((entry) => bundles.main.includes(entry.extension.name) && entry.tool.name.startsWith("discord_read_history_"));
  assert.deepEqual(mainHistory.map((entry) => entry.tool.name), ["discord_read_history_north", "discord_read_history_south"]);
  assert.deepEqual(mainHistory.map((entry) => entry.extension.name), ["pivot.discord.history.north", "pivot.discord.history.south"]);
  assert.ok(!bundles.executor.some((name) => name.startsWith("pivot.discord.history.")));
});

test("enabled: false on one tool entry drops that tool alone", async () => {
  const bundle = await executorBundle(await deployment({ "tool-edit": { package: "@pivot/coding-tools", settings: {}, enabled: false } }));
  assert.deepEqual(bundle.tools, BEFORE.tools.filter((tool) => tool !== "edit"));
  assert.deepEqual(bundle.sections, BEFORE.sections, "no prompt section moves with it");
  assert.deepEqual(bundle.profile, ["pivot.tool.bash", "pivot.tool.read", "pivot.tool.write", "codemode", "pivot.skills", ...BEFORE.profile], "only edit went");
});

// Issue 04's "done when", at the boundary the panel writes to: the scope the page sets is what each role gets after the
// new process composes the file (the panel and the swap are entries-panel.test.ts and supervisor.test.ts).
test("scope executor on the codemode entry: Main no longer holds codemode, the Executor still does", async () => {
  const bundle = await executorBundle(await deployment({ "tool-codemode": { package: "@pivot/coding-tools", settings: { scope: "executor" } } }));
  assert.ok(!bundle.main.includes("codemode"), `Main's bundle is ${bundle.main.join(", ")}`);
  assert.ok(bundle.tools.includes("codemode"), "the Executor keeps the tool");
  const mainOnly = await executorBundle(await deployment({ "tool-bash": { package: "@pivot/coding-tools", settings: { scope: "main" } } }));
  assert.ok(mainOnly.main.includes("pivot.tool.bash") && !mainOnly.tools.includes("bash"), "and main keeps a tool to Main alone");
});

test("scope both on the skills entry gives Main the skills list again, and the Executor keeps it", async () => {
  const both = await executorBundle(await deployment({ skills: { package: "@pivot/agent-skills", settings: { scope: "both" } } }));
  assert.ok(both.main.includes("pivot.skills"), `Main's bundle is ${both.main.join(", ")}`);
  assert.ok(both.sections.includes("skills"), "the Executor keeps the section");
  const unset = await executorBundle(await deployment({ skills: { package: "@pivot/agent-skills", settings: { include: ["*"] } } }));
  assert.ok(!unset.main.includes("pivot.skills"), "a configured entry naming no scope serves the Executor alone");
  assert.ok(unset.sections.includes("skills"));
});

test("a coding tool's entry id names its tool, and the scope it differs in is the only setting the default carries", () => {
  // `@pivot/coding-tools` is the one package serving several tools (agent-entries 02); an entry's id names its tool,
  // and this is where that is kept.
  for (const [entryId, entry] of Object.entries(DEFAULT_AGENT_ENTRIES)) {
    if (entry.package !== "@pivot/coding-tools") continue;
    const tool = entryId.replace(/^tool-/, "");
    assert.ok(entryId.startsWith("tool-"), `${entryId} is a coding-tool entry and must be named tool-<tool>`);
    assert.deepEqual(entry.settings, { scope: "both" });
    assert.ok(["bash", "read", "write", "edit", "codemode"].includes(tool), `${entryId} names a tool the package serves`);
  }
});
