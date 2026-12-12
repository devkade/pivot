import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createFakeHostServices } from "@pivot/extension-api/testing";
import type { Extension } from "@earendil-works/pi-durable";
import { describeSkills, loadSkills, pivotExtension } from "../src/index.ts";

// Read on demand before a final ready Report. A pin moves with the wording it pins, in the same commit as the change.
const PINS = {
  "SKILL.md": "2114f739b8f216afa5a0579e73103f51a20251d601763a287090701e3ded8267",
  "code.md": "ca4eca2cbe061175482307df934ab869ae2939fa8a969ec1c6898580875f0d5c",
  "research.md": "ac3bbdd76c2d8e64c0ac88cee1a285e69995065117c9fa9a817c03078857e595",
  "prototype.md": "883e42b2dd43207de0263d052bd5510f1764549054db0196faa9c60c67a0f65f",
  "plan.md": "d17ebe19871092fe42279341566b2c8af3da1b94c9ef11b89ebb16e0d7280d34",
  "ops.md": "f1996f4a3eebefb1d10cbd0173f2ebf8b67c34eea48016d1323f5e1a05cb87d7",
};

test("bundled Report skill and templates are pinned, complete assets", async () => {
  const dir = new URL("../skills/report-templates/", import.meta.url);
  assert.deepEqual((await readdir(dir)).sort(), Object.keys(PINS).sort());
  for (const [name, hash] of Object.entries(PINS)) {
    const text = await readFile(new URL(name, dir), "utf8");
    assert.equal(createHash("sha256").update(text).digest("hex"), hash, name);
    assert.ok(text.endsWith("\n") && !text.endsWith("\n\n") && !text.includes("\r"), name);
    if (name !== "SKILL.md") assert.deepEqual([...text.matchAll(/^(\d)\. /gm)].map((match) => Number(match[1])), [1, 2, 3, 4, 5, 6], name);
  }
});

test("an Executor in a Ticket folder discovers the bundled skill and can read its selected template", async () => {
  const root = await mkdtemp(join(tmpdir(), "pivot-report-skill-"));
  try {
    const ticketDir = join(root, "agent", "tickets", "example");
    const agentSkillsDir = join(root, "agent", ".agents", "skills");
    await mkdir(ticketDir, { recursive: true });
    // A separate process proves the advertised absolute path works from a Ticket cwd with no copied skill files.
    const script = `
      import { readFile } from "node:fs/promises";
      import { dirname, join } from "node:path";
      import { loadSkills, formatSkillsForPrompt } from ${JSON.stringify(new URL("../src/skills.ts", import.meta.url).href)};
      const loaded = await loadSkills({agentSkillsDir: ${JSON.stringify(agentSkillsDir)}, config: {paths: []}});
      const skill = loaded.skills.find(s => s.name === "report-templates");
      const body = await readFile(skill.path, "utf8");
      const template = await readFile(join(dirname(skill.path), "code.md"), "utf8");
      console.log(JSON.stringify({cwd: process.cwd(), prompt: formatSkillsForPrompt(loaded.skills), body, template}));
    `;
    const result = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", script], { cwd: ticketDir, encoding: "utf8" })) as { cwd: string; prompt: string; body: string; template: string };
    assert.equal(result.cwd, await realpath(ticketDir));
    assert.match(result.prompt, /- report-templates:.*\/SKILL\.md\)/);
    assert.doesNotMatch(result.prompt, /## Ordinary tables|1\. Conclusion/);
    assert.match(result.body, /Read only the matching file/);
    assert.match(result.template, /## Code Report/);
    assert.match(result.template, /ordinary matrix of real-surface results in Markdown/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("agent copies can override the bundled Report skill and its provenance is labelled", async () => {
  const root = await mkdtemp(join(tmpdir(), "pivot-report-override-"));
  try {
    const bundled = await loadSkills({ agentSkillsDir: root, config: { paths: [] } });
    assert.ok(describeSkills(bundled).some((line) => line.startsWith("report-templates (bundled) ")));
    const own = join(root, "report-templates");
    await mkdir(own);
    const path = join(own, "SKILL.md");
    await writeFile(path, "---\nname: report-templates\ndescription: Own reporting rules\n---\nUse the team's template.\n");
    const overridden = await loadSkills({ agentSkillsDir: root, config: { paths: [] } });
    assert.equal(overridden.skills.find((skill) => skill.name === "report-templates")?.path, path);
    assert.equal(overridden.warnings.length, 1);
    assert.ok(describeSkills(overridden).some((line) => line.startsWith("report-templates (agent) ")));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the default skills section advertises the bundled skill only to a role with a reader", async () => {
  const extension = pivotExtension.create({}, createFakeHostServices({ entryId: "skills" })).agent!;
  assert.equal(extension.scope, "executor");
  const section = (extension.durable as Extension).sections!.find((part) => part.key === "skills")!;
  const input = (tools: { name: string }[]) => ({ agent: { tools } }) as never;
  assert.equal(await section.render(input([]), undefined as never), undefined);
  const text = await section.render(input([{ name: "read" }]), undefined as never);
  assert.match(text ?? "", /report-templates:.*\/SKILL\.md/);
  assert.doesNotMatch(text ?? "", /1\. Conclusion|## Ordinary tables/);
});
