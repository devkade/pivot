import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import fc from "fast-check";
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
  assert.deepEqual(parseSkillFile(skill("from-file", "the description"), "from-dir"), { name: "from-file", description: "the description", userOnly: false });
  assert.deepEqual(parseSkillFile("# Heading\n\nWhen you report, check the file.\n", "from-dir"), {
    name: "from-dir",
    description: "When you report, check the file.",
    userOnly: false,
  });
  assert.deepEqual(parseSkillFile("---\nname: only-name\n---\nbody line\n", "from-dir"), { name: "only-name", description: "body line", userOnly: false });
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

test("skills: a block description (`>`, `>-`, `|`) is read from its indented lines, folded to one line", () => {
  const folded = "---\nname: folded\ndescription: >-\n  First line of the description\n  and its second line.\n\n  After a blank line.\nother: x\n---\nbody\n";
  assert.equal(parseSkillFile(folded, "dir").description, "First line of the description and its second line. After a blank line.");
  const literal = "---\ndescription: |\n    Kept as one prompt line\n    all the same.\nname: literal\n---\nbody\n";
  assert.deepEqual(parseSkillFile(literal, "dir"), { name: "literal", description: "Kept as one prompt line all the same.", userOnly: false });
  const kept = "---\nname: kept\ndescription: >+ # a comment\n  Kept text.\nnext: y\n---\nbody\n";
  assert.equal(parseSkillFile(kept, "dir").description, "Kept text.");
  assert.equal(parseSkillFile("---\ndescription: >2-\n  Indent first.\n---\nbody\n", "dir").description, "Indent first.");
  assert.equal(parseSkillFile("---\nname: quoted\ndescription: \">\"\n---\nbody\n", "dir").description, ">", "a quoted marker is plain text");
  // A block marker with nothing indented under it is no description, so the body's first line stands in, as before.
  assert.equal(parseSkillFile("---\nname: empty\ndescription: >\n---\nbody line\n", "dir").description, "body line");
});

test("skills: a skill directory reached through a symbolic link loads like any other", async () => {
  const { home: base, shared, agent } = await home();
  const elsewhere = join(base, "elsewhere");
  await put(elsewhere, "linked", skill("linked", "Lives in another folder"));
  await symlink(join(elsewhere, "linked"), join(shared, "linked"));
  await writeFile(join(shared, "a-file"), "not a directory");
  await symlink(join(shared, "a-file"), join(shared, "file-link"));
  await symlink(join(base, "nowhere"), join(shared, "dangling"));
  const loaded = await loadSkills({ agentSkillsDir: agent, home: base, config: { include: ["linked", "file-link", "dangling"] } });
  assert.deepEqual(loaded.skills.map((s) => [s.name, s.path]), [["linked", join(shared, "linked", "SKILL.md")]]);
  assert.deepEqual(loaded.warnings, []);
});

test("skills: include \"*\" offers every shared skill except one marked for a person to invoke; a named one still loads", async () => {
  const { home: base, shared, agent } = await home();
  await put(shared, "alpha", skill("alpha", "First"));
  await put(shared, "beta", skill("beta", "Second"));
  await put(shared, "typed", "---\nname: typed\ndisable-model-invocation: true\ndescription: A person types this one\n---\nbody\n");
  await put(shared, "unmarked", "---\nname: unmarked\ndisable-model-invocation: false\ndescription: Marked false\n---\nbody\n");
  await put(agent, "own-typed", "---\nname: own-typed\ndisable-model-invocation: true\ndescription: Pivot's own\n---\nbody\n");

  const all = await loadSkills({ agentSkillsDir: agent, home: base, config: { include: ["*"] } });
  assert.deepEqual(all.skills.map((s) => s.name), ["alpha", "beta", "unmarked", "own-typed"], "the agent directory is unchanged: everything in it loads");

  const named = await loadSkills({ agentSkillsDir: agent, home: base, config: { include: ["*", "typed"] } });
  assert.deepEqual(named.skills.map((s) => s.name), ["alpha", "beta", "typed", "unmarked", "own-typed"]);

  // Without the wildcard an explicit list behaves exactly as before, a marked skill included.
  const listed = await loadSkills({ agentSkillsDir: agent, home: base, config: { include: ["typed"] } });
  assert.deepEqual(listed.skills.map((s) => s.name), ["typed", "own-typed"]);
});

test("skills: the user-only mark is read as YAML reads a boolean, so \"*\" never offers a marked skill by a spelling slip", () => {
  const marked = (value: string): boolean => parseSkillFile(`---\nname: x\ndisable-model-invocation: ${value}\n---\nbody\n`, "x").userOnly;
  assert.deepEqual(["true", "True", "TRUE", "true # person only", '"true"'].map(marked), [true, true, true, true, true]);
  assert.deepEqual(["false", "no-such", ""].map(marked), [false, false, false]);
});

test("41169a62: wildcard discovery honors supported user-only frontmatter spellings", async () => {
  const { home: base, shared, agent } = await home();
  await fc.assert(fc.asyncProperty(
    fc.boolean(),
    fc.constantFrom("", "upper", "title"),
    fc.constantFrom("", "'", '"'),
    fc.constantFrom(" ", "  ", "\t"),
    fc.constantFrom("", " # person preference"),
    async (marked, casing, quote, space, comment) => {
      const word = marked ? "true" : "false";
      const value = casing === "upper" ? word.toUpperCase() : casing === "title" ? word[0]!.toUpperCase() + word.slice(1) : word;
      const text = `---\nname: sample\ndisable-model-invocation:${space}${quote}${value}${quote}${comment}\ndescription: Sample\n---\nbody\n`;
      await put(shared, "sample", text);
      const { skills } = await loadSkills({ agentSkillsDir: agent, home: base, config: { include: ["*"] } });
      assert.deepEqual(skills.map(({ name }) => name), marked ? [] : ["sample"]);
    },
  ), { seed: 41169, numRuns: 80 });
});

test("fc29b755: indentation and chomping indicator order preserve a block description", () => {
  fc.assert(fc.property(
    fc.constantFrom(">", "|"),
    fc.integer({ min: 1, max: 9 }),
    fc.constantFrom("+", "-"),
    fc.constantFrom("", " # description"),
    fc.constantFrom(" ", "  ", "\t"),
    (style, indent, chomp, comment, space) => {
      const padding = " ".repeat(indent);
      for (const header of [`${style}${indent}${chomp}`, `${style}${chomp}${indent}`]) {
        const text = `---\ndescription:${space}${header}${comment}\n${padding}First line\n\n${padding}Second line\nname: sample\n---\nbody\n`;
        assert.deepEqual(parseSkillFile(text, "fallback"), { name: "sample", description: "First line Second line", userOnly: false });
      }
    },
  ), { seed: 292755, numRuns: 100 });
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
