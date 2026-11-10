import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { ConfigError } from "../src/config.ts";
import { composeLayers, executorLayers, INSTRUCTION_FILE_CAP, loadInstructions, loadInstructionsFromConfig, mainLayers, type InstructionLayer } from "../src/instructions.ts";

const dir = await mkdtemp(join(tmpdir(), "pivot-instructions-"));
after(() => rm(dir, { recursive: true, force: true }));

let counter = 0;
// A home with bot/ and agent/, so both role files have their own folder as the layout says.
async function homeWith(files: Readonly<Record<string, string>>): Promise<string> {
  const homeDir = join(dir, `home-${counter++}`);
  await mkdir(join(homeDir, "bot"), { recursive: true });
  await mkdir(join(homeDir, "agent"), { recursive: true });
  for (const [name, content] of Object.entries(files)) await writeFile(join(homeDir, name), content);
  return homeDir;
}

const facts = { instance: "dev", stateDir: "/bot/state", workRoot: "/agent/tickets", mainModel: "prov/main-1", executorModel: "prov/exec-1" };

test("the environment layer gains a time zone line only for a zone other than UTC", () => {
  const environmentText = (timeZone?: string): string => mainLayers({ environment: { ...facts, timeZone } })[0].text;
  assert.equal(environmentText("UTC"), environmentText(), "an unset zone and UTC give byte-identical text");
  assert.doesNotMatch(environmentText(), /time/i);
  assert.match(environmentText("Asia/Seoul"), /^Times in what you read are shown in Asia\/Seoul, not UTC;/m);
});

test("composeLayers of an empty list is an empty string", () => {
  assert.equal(composeLayers([]), "");
});

test("composeLayers renders each layer under one leading heading, joined by a blank line", () => {
  const layers: InstructionLayer[] = [
    { id: "environment", title: "Environment", source: "generated", text: "fact one" },
    { id: "role", title: "Main role", source: "/home/bot/AGENTS.md", text: "be kind" },
  ];
  assert.equal(
    composeLayers(layers),
    ["# Instance context", "", "## Environment", "(generated)", "", "fact one", "", "## Main role", "(/home/bot/AGENTS.md)", "", "be kind"].join("\n"),
  );
});

test("mainLayers builds environment, then the role file, and never a project layer", () => {
  const layers = mainLayers({ environment: facts, role: { source: "/home/bot/AGENTS.md", text: "greet people" } });
  assert.deepEqual(layers.map((l) => l.id), ["environment", "role"]);
  assert.equal(layers[1]?.source, "/home/bot/AGENTS.md");
  assert.equal(layers[1]?.text, "greet people");
});

test("mainLayers omits the role layer when the file was not read", () => {
  assert.deepEqual(mainLayers({ environment: facts }).map((l) => l.id), ["environment"]);
});

test("executorLayers builds environment, the Executors' role file, then one project layer per directory", () => {
  const layers = executorLayers({
    environment: facts,
    role: { source: "/home/agent/AGENTS.md", text: "write clean code" },
    projects: [{ source: "/repo-a/AGENTS.md", text: "use tabs" }, { source: "/repo-b/AGENTS.md", text: "use spaces" }],
  });
  assert.deepEqual(layers.map((l) => l.id), ["environment", "role", "project", "project"]);
  assert.equal(layers[1]?.source, "/home/agent/AGENTS.md");
  assert.equal(layers[2]?.source, "/repo-a/AGENTS.md");
  assert.equal(composeLayers([layers[2]!]).split("/repo-a/AGENTS.md").length - 1, 1, "the path is printed once");
  assert.ok(layers[2]?.title.includes("someone else's text"), "the project layer's title marks it as someone else's text");
  assert.ok(layers[2]?.text.includes("use tabs"), "the project layer carries the file's text");
});

test("composeLayers is pure: the same layers compose to the same string every time", () => {
  const layers = executorLayers({ environment: facts, projects: [{ source: "/repo/AGENTS.md", text: "x" }] });
  assert.equal(composeLayers(layers), composeLayers(layers));
});

test("loadInstructions: with no files, each role's string carries only the environment layer, platform-neutral", async () => {
  const homeDir = await homeWith({});
  const result = await loadInstructions({ botDir: join(homeDir, "bot"), agentDir: join(homeDir, "agent"), instance: "dev", models: { main: "prov/main-1", executor: "prov/exec-1" }, projects: [] });
  assert.ok(result.main.includes("## Environment"));
  assert.ok(result.main.includes("dev"), "the instance name is in the environment layer");
  assert.ok(!result.main.includes("## Main role") && !result.main.includes("## Executor role"), "no other layer heading appears");
  assert.equal(result.files.length, 0);
  for (const word of ["discord", "slack", "telegram"]) {
    assert.ok(!result.main.toLowerCase().includes(word), `the environment layer never names the platform word "${word}"`);
    assert.ok(!result.executor.toLowerCase().includes(word), `the environment layer never names the platform word "${word}"`);
  }
});

test("loadInstructions: the environment layer names bot/state and agent/tickets, the paths a Ticket actually runs under", async () => {
  const homeDir = await homeWith({});
  const result = await loadInstructions({ botDir: join(homeDir, "bot"), agentDir: join(homeDir, "agent"), instance: "dev", models: { main: "a", executor: "b" }, projects: [] });
  assert.ok(result.executor.includes(join(homeDir, "bot", "state")), "the state directory is bot/state");
  assert.ok(result.executor.includes(join(homeDir, "agent", "tickets")), "a Ticket's work directory is agent/tickets");
});

test("loadInstructions: bot/AGENTS.md is Main's alone and agent/AGENTS.md is the Executor's alone", async () => {
  const homeDir = await homeWith({ "bot/AGENTS.md": "greet people", "agent/AGENTS.md": "write clean code" });
  const result = await loadInstructions({ botDir: join(homeDir, "bot"), agentDir: join(homeDir, "agent"), instance: "dev", models: { main: "a", executor: "b" }, projects: [] });
  assert.ok(result.main.includes("greet people"));
  assert.ok(!result.main.includes("write clean code"), "Main never reads agent/AGENTS.md");
  assert.ok(result.executor.includes("write clean code"));
  assert.ok(!result.executor.includes("greet people"), "the Executor never reads bot/AGENTS.md");
  assert.deepEqual(result.files.map((f) => f.path), [join(homeDir, "bot", "AGENTS.md"), join(homeDir, "agent", "AGENTS.md")]);
});

test("loadInstructions: a project's AGENTS.md is in the Executor's string, quoted with its path, and never in Main's", async () => {
  const homeDir = await homeWith({});
  const project = join(dir, `project-${counter++}`);
  await mkdir(project, { recursive: true });
  await writeFile(join(project, "AGENTS.md"), "use tabs, not spaces");
  const result = await loadInstructions({ botDir: join(homeDir, "bot"), agentDir: join(homeDir, "agent"), instance: "dev", models: { main: "a", executor: "b" }, projects: [project] });
  assert.ok(result.executor.includes("use tabs, not spaces"));
  assert.ok(result.executor.includes(join(project, "AGENTS.md")));
  assert.ok(!result.main.includes("use tabs, not spaces"), "Main never includes a project layer");
});

test("loadInstructions: a project directory with no AGENTS.md adds no layer and is not an error", async () => {
  const homeDir = await homeWith({});
  const project = join(dir, `project-${counter++}`);
  await mkdir(project, { recursive: true });
  const result = await loadInstructions({ botDir: join(homeDir, "bot"), agentDir: join(homeDir, "agent"), instance: "dev", models: { main: "a", executor: "b" }, projects: [project] });
  assert.ok(!result.executor.includes("## Project"));
  assert.equal(result.files.length, 0);
});

test("loadInstructions: a file over the character cap throws a ConfigError naming the file and the cap, never truncating", async () => {
  const homeDir = await homeWith({ "bot/AGENTS.md": "x".repeat(INSTRUCTION_FILE_CAP + 1) });
  await assert.rejects(
    loadInstructions({ botDir: join(homeDir, "bot"), agentDir: join(homeDir, "agent"), instance: "dev", models: { main: "a", executor: "b" }, projects: [] }),
    (error: unknown) => {
      assert.ok(error instanceof ConfigError);
      assert.ok(error.message.includes("AGENTS.md"));
      assert.ok(error.message.includes(String(INSTRUCTION_FILE_CAP)));
      return true;
    },
  );
});

test("loadInstructions: an unreadable file (not just missing) is reported, naming the file", async () => {
  const homeDir = await homeWith({});
  await mkdir(join(homeDir, "bot", "AGENTS.md"));
  await assert.rejects(
    loadInstructions({ botDir: join(homeDir, "bot"), agentDir: join(homeDir, "agent"), instance: "dev", models: { main: "a", executor: "b" }, projects: [] }),
    (error: unknown) => {
      assert.ok(error instanceof ConfigError);
      assert.ok(error.message.includes("AGENTS.md"));
      return true;
    },
  );
});

// The layout guard (ADR 0014, layout issue 02): an old home must stop naming the migration, never start on the new paths
// with the instructions silently empty.
test("loadInstructions: a home of the old layout stops with a ConfigError naming the migration command", async () => {
  const homeDir = await homeWith({ "bot/SOUL.md": "be kind" });
  await assert.rejects(
    loadInstructions({ botDir: join(homeDir, "bot"), agentDir: join(homeDir, "agent"), instance: "dev", models: { main: "a", executor: "b" }, projects: [] }),
    (error: unknown) => {
      assert.ok(error instanceof ConfigError);
      assert.equal(error.code, "layout");
      assert.ok(error.message.includes("SOUL.md"));
      assert.ok(error.message.includes("npm run migrate"), "the message names the command that fixes it");
      return true;
    },
  );
});

test("loadInstructionsFromConfig reads the model ids and the project directories off the settings file's own fields", async () => {
  const homeDir = await homeWith({ "bot/AGENTS.md": "greet people" });
  const config = { instance: "dev", models: { main: { provider: "p", model: "m1" }, executor: { provider: "p", model: "m2" } }, instructions: { projects: [] } };
  const result = await loadInstructionsFromConfig(config, { botDir: join(homeDir, "bot"), agentDir: join(homeDir, "agent") });
  assert.ok(result.main.includes("p/m1") && result.main.includes("p/m2"), "both model ids are in the environment layer");
  assert.ok(result.main.includes("greet people"));
});
