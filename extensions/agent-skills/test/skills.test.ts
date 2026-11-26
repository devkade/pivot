import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createFakeHostServices } from "@pivot/extension-api/testing";
import { pivotExtension } from "../src/index.ts";
import { describeSkills, formatSkillsForPrompt, loadSkills, parseSkillFile } from "../src/skills.ts";

const dir = await mkdtemp(join(tmpdir(), "pivot-skills-"));
process.on("exit", () => {
  void rm(dir, { recursive: true, force: true });
});

let counter = 0;
async function home(): Promise<{ home: string; shared: string; agent: string }> {
  const base = join(dir, `h${counter++}`);
  const shared = join(base, ".agents", "skills");
  const agentSkills = join(base, "agent", ".agents", "skills");
  await mkdir(shared, { recursive: true });
  await mkdir(agentSkills, { recursive: true });
  return { home: base, shared, agent: agentSkills };
}

const skill = (name: string, description: string, body = "Do the thing."): string => `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;

async function put(dir: string, name: string, text: string): Promise<string> {
  await mkdir(join(dir, name), { recursive: true });
  const path = join(dir, name, "SKILL.md");
  await writeFile(path, text);
  return path;
}

test("skills: the agent directory is always available; a shared skill needs its name in include", async () => {
  const { home: base, shared, agent } = await home();
  const own = await put(agent, "own-skill", skill("own-skill", "Pivot's own"));
  const listed = await put(shared, "listed", skill("listed", "The person allowed this one"));
  await put(shared, "unlisted", skill("unlisted", "Nobody allowed this"));

  const loaded = await loadSkills({ agentSkillsDir: agent, home: base, config: { include: ["listed"] } });
  assert.deepEqual(loaded.skills.map((s) => s.name).sort(), ["listed", "own-skill"]);
  assert.equal(loaded.skills.find((s) => s.name === "own-skill")?.path, own);
  assert.equal(loaded.skills.find((s) => s.name === "listed")?.path, listed);
  assert.equal(loaded.skills.find((s) => s.name === "listed")?.shared, true);
  assert.equal(loaded.warnings.length, 0);
});

test("skills: with no allow list the shared directory contributes nothing, so an Executor pays for no file read", async () => {
  const { home: base, shared, agent } = await home();
  await put(shared, "unlisted", skill("unlisted", "Not allowed"));
  const loaded = await loadSkills({ agentSkillsDir: agent, home: base, config: { paths: ["~/.agents/skills"] } });
  assert.deepEqual(loaded.skills, []);
});

test("skills: a later path wins a name clash, so the agent's own copy wins over the shared one", async () => {
  const { home: base, shared, agent } = await home();
  const own = await put(agent, "same", skill("same", "Pivot's copy"));
  await put(shared, "same", skill("same", "The user's copy"));
  const loaded = await loadSkills({ agentSkillsDir: agent, home: base, config: { include: ["same"] } });
  assert.equal(loaded.skills.length, 1);
  assert.equal(loaded.skills[0]?.path, own);
  assert.equal(loaded.skills[0]?.description, "Pivot's copy");
  assert.equal(loaded.warnings.length, 1);
  assert.match(loaded.warnings[0]!, /is overridden by/);
});

test("skills: a directory without SKILL.md is not a skill, and a missing directory is not a warning", async () => {
  const { home: base, agent } = await home();
  await mkdir(join(agent, "not-a-skill"), { recursive: true });
  const loaded = await loadSkills({ agentSkillsDir: join(base, "missing"), home: base, config: { paths: [] } });
  assert.deepEqual(loaded.skills, []);
  assert.deepEqual(loaded.warnings, []);
});

test("skills: the file's own name and description win; without a frontmatter block the directory names it", () => {
  assert.deepEqual(parseSkillFile(skill("from-file", "the description"), "from-dir"), { name: "from-file", description: "the description" });
  assert.deepEqual(parseSkillFile("# Heading\n\nWhen you report, check the file.\n", "from-dir"), {
    name: "from-dir",
    description: "When you report, check the file.",
  });
  assert.deepEqual(parseSkillFile("---\nname: only-name\n---\nbody line\n", "from-dir"), { name: "only-name", description: "body line" });
});

test("skills: the prompt text carries name, description and path, one line per skill, and nothing when there is none", async () => {
  const { home: base, shared, agent } = await home();
  assert.equal(formatSkillsForPrompt([]), undefined);
  const listed = await put(shared, "listed", skill("listed", "The person allowed this one"));
  const own = await put(agent, "own", skill("own", "Pivot's own"));
  const loaded = await loadSkills({ agentSkillsDir: agent, home: base, config: { include: ["listed"] } });
  const text = formatSkillsForPrompt(loaded.skills)!;
  assert.ok(text.includes(`- listed: The person allowed this one (${listed})`));
  assert.ok(text.includes(`- own: Pivot's own (${own})`));
  assert.equal(text.split("\n").length, 3, "a lead line and one line per skill");
  assert.ok(text.length < 1_000, `the default section stays small: ${text.length} characters`);

  const described = describeSkills(loaded);
  assert.ok(described.some((line) => line.startsWith("listed (shared) ")));
  assert.ok(described.some((line) => line.startsWith("own (agent) ")));
});

test("skills: the entry's assignment note lists every available skill with its path and says to read them first, and is absent with none", async () => {
  const { agent } = await home();
  const services = (skillsDir: string) => createFakeHostServices({ entryId: "skills", skillsDir });
  const empty = pivotExtension.create({}, services(agent)).agent!;
  assert.deepEqual(await empty.assignmentNote!(), {});
  const first = await put(agent, "13f-analyzer", skill("13f-analyzer", "Analyze 13F filings"));
  const second = await put(agent, "fuzzy-name-search", skill("fuzzy-name-search", "Find a fund by name"));
  const note = (await pivotExtension.create({}, services(agent)).agent!.assignmentNote!())?.text ?? "";
  assert.ok(note.startsWith("Skills available for this work. Before you start, read the SKILL.md"));
  assert.ok(note.includes(`- 13f-analyzer: Analyze 13F filings (${first})`));
  assert.ok(note.includes(`- fuzzy-name-search: Find a fund by name (${second})`));
});

test("skills: readFirst opens the first message with one line naming that skill, and names nothing when it is missing", async () => {
  const { agent } = await home();
  const services = createFakeHostServices({ entryId: "skills", skillsDir: agent });
  const path = await put(agent, "pstack-tdd", skill("pstack-tdd", "TDD bug fix"));
  const lead = (await pivotExtension.create({ readFirst: "pstack-tdd" }, services).agent!.assignmentNote!())?.lead;
  assert.equal(lead, `Read the pstack-tdd skill (${path}) first and follow its procedure.`);
  assert.equal((await pivotExtension.create({ readFirst: "no-such-skill" }, services).agent!.assignmentNote!())?.lead, undefined);
  assert.equal((await pivotExtension.create({}, services).agent!.assignmentNote!())?.lead, undefined);
});
