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
async function botDirWith(files: Readonly<Record<string, string>>): Promise<string> {
  const base = join(dir, `bot-${counter++}`);
  await mkdir(base, { recursive: true });
  for (const [name, content] of Object.entries(files)) await writeFile(join(base, name), content);
  return base;
}

const facts = { instance: "dev", botDir: "/bot", workRoot: "/agent/work", mainModel: "prov/main-1", executorModel: "prov/exec-1" };

test("composeLayers of an empty list is an empty string", () => {
  assert.equal(composeLayers([]), "");
});

test("composeLayers renders each layer under one leading heading, joined by a blank line", () => {
  const layers: InstructionLayer[] = [
    { id: "environment", title: "Environment", source: "generated", text: "fact one" },
    { id: "soul", title: "Soul", source: "/bot/SOUL.md", text: "be kind" },
  ];
  assert.equal(
    composeLayers(layers),
    ["# Instance context", "", "## Environment", "(generated)", "", "fact one", "", "## Soul", "(/bot/SOUL.md)", "", "be kind"].join("\n"),
  );
});

test("mainLayers builds environment, then soul, then role, in that order, and never a project layer", () => {
  const layers = mainLayers({
    environment: facts,
    soul: { source: "/bot/SOUL.md", text: "be kind" },
    role: { source: "/bot/MAIN.md", text: "greet people" },
  });
  assert.deepEqual(layers.map((l) => l.id), ["environment", "soul", "role"]);
  assert.equal(layers[2]?.source, "/bot/MAIN.md");
  assert.equal(layers[2]?.text, "greet people");
});

test("mainLayers omits soul and role when neither file was read", () => {
  const layers = mainLayers({ environment: facts });
  assert.deepEqual(layers.map((l) => l.id), ["environment"]);
});

test("executorLayers builds environment, soul, role, then one project layer per directory, and never includes MAIN.md", () => {
  const layers = executorLayers({
    environment: facts,
    soul: { source: "/bot/SOUL.md", text: "be kind" },
    role: { source: "/bot/EXECUTOR.md", text: "write clean code" },
    projects: [{ source: "/repo-a/AGENTS.md", text: "use tabs" }, { source: "/repo-b/AGENTS.md", text: "use spaces" }],
  });
  assert.deepEqual(layers.map((l) => l.id), ["environment", "soul", "role", "project", "project"]);
  assert.equal(layers[2]?.source, "/bot/EXECUTOR.md");
  assert.equal(layers[3]?.source, "/repo-a/AGENTS.md");
  assert.equal(composeLayers([layers[3]!]).split("/repo-a/AGENTS.md").length - 1, 1, "the path is printed once");
  assert.ok(layers[3]?.title.includes("someone else's text"), "the project layer's title marks it as someone else's text");
  assert.ok(layers[3]?.text.includes("use tabs"), "the project layer carries the file's text");
});

test("composeLayers is pure: the same layers compose to the same string every time", () => {
  const layers = executorLayers({ environment: facts, projects: [{ source: "/repo/AGENTS.md", text: "x" }] });
  assert.equal(composeLayers(layers), composeLayers(layers));
});

test("loadInstructions: with no files, each role's string carries only the environment layer, platform-neutral", async () => {
  const botDir = await botDirWith({});
  const result = await loadInstructions({ botDir, instance: "dev", agentDir: "/agent", models: { main: "prov/main-1", executor: "prov/exec-1" }, projects: [] });
  assert.ok(result.main.includes("## Environment"));
  assert.ok(result.main.includes("dev"), "the instance name is in the environment layer");
  assert.ok(!result.main.includes("## Soul") && !result.main.includes("## Main role"), "no other layer heading appears");
  assert.equal(result.files.length, 0);
  for (const word of ["discord", "slack", "telegram"]) {
    assert.ok(!result.main.toLowerCase().includes(word), `the environment layer never names the platform word "${word}"`);
    assert.ok(!result.executor.toLowerCase().includes(word), `the environment layer never names the platform word "${word}"`);
  }
});

test("loadInstructions: SOUL.md, MAIN.md and EXECUTOR.md each add a layer in file order, and an empty file is ignored", async () => {
  const botDir = await botDirWith({ "SOUL.md": "be kind", "MAIN.md": "greet people", "EXECUTOR.md": "write clean code", "UNUSED.md": "   \n  " });
  const result = await loadInstructions({ botDir, instance: "dev", agentDir: "/agent", models: { main: "a", executor: "b" }, projects: [] });
  assert.ok(result.main.includes("be kind") && result.main.includes("greet people"));
  assert.ok(!result.main.includes("write clean code"), "Main never includes EXECUTOR.md");
  assert.ok(result.executor.includes("be kind") && result.executor.includes("write clean code"));
  assert.ok(!result.executor.includes("greet people"), "the Executor never includes MAIN.md");
  assert.deepEqual(
    result.files.map((f) => f.path.split("/").pop()),
    ["SOUL.md", "MAIN.md", "EXECUTOR.md"],
  );
});

test("loadInstructions: a project's AGENTS.md is in the Executor's string, quoted with its path, and never in Main's", async () => {
  const botDir = await botDirWith({});
  const project = join(dir, `project-${counter++}`);
  await mkdir(project, { recursive: true });
  await writeFile(join(project, "AGENTS.md"), "use tabs, not spaces");
  const result = await loadInstructions({ botDir, instance: "dev", agentDir: "/agent", models: { main: "a", executor: "b" }, projects: [project] });
  assert.ok(result.executor.includes("use tabs, not spaces"));
  assert.ok(result.executor.includes(join(project, "AGENTS.md")));
  assert.ok(!result.main.includes("use tabs, not spaces"), "Main never includes a project layer");
});

test("loadInstructions: a project directory with no AGENTS.md adds no layer and is not an error", async () => {
  const botDir = await botDirWith({});
  const project = join(dir, `project-${counter++}`);
  await mkdir(project, { recursive: true });
  const result = await loadInstructions({ botDir, instance: "dev", agentDir: "/agent", models: { main: "a", executor: "b" }, projects: [project] });
  assert.ok(!result.executor.includes("## Project"));
  assert.equal(result.files.length, 0);
});

test("loadInstructions: a file over the character cap throws a ConfigError naming the file and the cap, never truncating", async () => {
  const botDir = await botDirWith({ "SOUL.md": "x".repeat(INSTRUCTION_FILE_CAP + 1) });
  await assert.rejects(
    loadInstructions({ botDir, instance: "dev", agentDir: "/agent", models: { main: "a", executor: "b" }, projects: [] }),
    (error: unknown) => {
      assert.ok(error instanceof ConfigError);
      assert.ok(error.message.includes("SOUL.md"));
      assert.ok(error.message.includes(String(INSTRUCTION_FILE_CAP)));
      return true;
    },
  );
});

test("loadInstructions: an unreadable file (not just missing) is reported, naming the file", async () => {
  const botDir = await botDirWith({});
  await mkdir(join(botDir, "SOUL.md"));
  await assert.rejects(
    loadInstructions({ botDir, instance: "dev", agentDir: "/agent", models: { main: "a", executor: "b" }, projects: [] }),
    (error: unknown) => {
      assert.ok(error instanceof ConfigError);
      assert.ok(error.message.includes("SOUL.md"));
      return true;
    },
  );
});

test("loadInstructionsFromConfig reads the model ids and the project directories off the settings file's own fields", async () => {
  const botDir = await botDirWith({ "MAIN.md": "greet people" });
  const config = { instance: "dev", models: { main: { provider: "p", model: "m1" }, executor: { provider: "p", model: "m2" } }, instructions: { projects: [] } };
  const result = await loadInstructionsFromConfig(config, { botDir, agentDir: "/agent" });
  assert.ok(result.main.includes("p/m1") && result.main.includes("p/m2"), "both model ids are in the environment layer");
  assert.ok(result.main.includes("greet people"));
});
