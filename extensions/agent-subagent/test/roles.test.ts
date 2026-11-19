import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { formatRolesForPrompt, loadRoles, parseList, parseModel, parseRoleFile, roleFromText, specsOf } from "../src/roles.ts";

const REVIEWER = `---
name: reviewer
description: Judges a claim against its acceptance criteria.
tools: [read, bash, verdict]
maxTurns: 20
model: opencodex/anthropic2/claude-sonnet-5-5
---

You judge a claim. A finding names the file, the claim and the command that shows it.
`;

test("a role file yields its name, description, tools, turn count, model and prompt", () => {
  const parsed = roleFromText(REVIEWER, "ignored", "/x/reviewer.md");
  assert.deepEqual(parsed.warnings, []);
  const role = parsed.role!;
  assert.equal(role.name, "reviewer");
  assert.equal(role.description, "Judges a claim against its acceptance criteria.");
  assert.deepEqual(role.tools, ["read", "bash", "verdict"]);
  assert.equal(role.maxTurns, 20);
  assert.deepEqual(role.model, { provider: "opencodex", modelId: "anthropic2/claude-sonnet-5-5" });
  assert.equal(role.prompt, "You judge a claim. A finding names the file, the claim and the command that shows it.");
});

test("a role with no description is described by its first paragraph, and skipped when it names no tools", () => {
  // No frontmatter means no tools either, so this file cannot be a role: the parser must not invent a tool set.
  const bare = roleFromText("# A helper\n\nIt scouts the repo for one answer.\n", "scout", "/x/scout.md");
  assert.equal(bare.role, undefined);
  assert.deepEqual(bare.warnings, ['/x/scout.md: role "scout" names no tools, so a child of it could do nothing; skipped']);

  // With tools but no description, the first paragraph stands in: a coordinator choosing a role needs something to read.
  const described = roleFromText("---\nname: scout\ntools: [read]\n---\n# A helper\n\nIt scouts the repo for one answer.\n", "scout", "/x/scout.md");
  assert.equal(described.role!.description, "It scouts the repo for one answer.");
  assert.deepEqual(described.warnings, []);
});

test("a role that names no tools is skipped with a warning rather than loading an empty child", () => {
  const parsed = roleFromText("---\nname: idle\n---\nDo nothing.\n", "idle", "/x/idle.md");
  assert.equal(parsed.role, undefined);
  assert.match(parsed.warnings.join("\n"), /names no tools/);
});

test("a bad maxTurns falls back to the default and says so, rather than failing the role", () => {
  const parsed = roleFromText("---\nname: r\ntools: [read]\nmaxTurns: lots\n---\nBody.\n", "r", "/x/r.md");
  assert.equal(parsed.role!.maxTurns, 30);
  assert.match(parsed.warnings.join("\n"), /maxTurns "lots"/);
});

test("a model without a provider is dropped with a warning: provider/model is the only form", () => {
  const parsed = roleFromText("---\nname: r\ntools: [read]\nmodel: gpt-6-sol\n---\nBody.\n", "r", "/x/r.md");
  assert.equal(parsed.role!.model, undefined);
  assert.match(parsed.warnings.join("\n"), /without a provider/);
});

test("parseList accepts the bracketed and bare forms, and drops quotes and blanks", () => {
  assert.deepEqual(parseList("[read, bash]"), ["read", "bash"]);
  assert.deepEqual(parseList("read, bash"), ["read", "bash"]);
  assert.deepEqual(parseList('["read", \'bash\', ]'), ["read", "bash"]);
  assert.deepEqual(parseList("read"), ["read"]);
  assert.deepEqual(parseList(""), []);
});

test("parseModel splits on the first slash, so a nested model id keeps its own path", () => {
  assert.deepEqual(parseModel("opencodex/anthropic2/claude-sonnet-5-5"), { provider: "opencodex", modelId: "anthropic2/claude-sonnet-5-5" });
  assert.equal(parseModel("no-slash"), undefined);
  assert.equal(parseModel("/leading"), undefined);
  assert.equal(parseModel("trailing/"), undefined);
});

test("parseRoleFile leaves a file without frontmatter whole, body included", () => {
  const { front, body } = parseRoleFile("# Title\n\ntext\n");
  assert.deepEqual(front, {});
  assert.equal(body, "# Title\n\ntext\n");
});

test("loadRoles on a directory that does not exist is empty, not an error: no roles is a valid install", async () => {
  const dir = join(tmpdir(), `pivot-roles-missing-${process.pid}-${Date.now()}`);
  const loaded = await loadRoles(dir);
  assert.deepEqual(loaded.roles, []);
  assert.deepEqual(loaded.warnings, []);
});

test("loadRoles reads every markdown file in file-name order and ignores other files", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pivot-roles-"));
  try {
    writeFileSync(join(dir, "b-scout.md"), "---\nname: scout\ntools: [read]\n---\nScout.\n");
    writeFileSync(join(dir, "a-reviewer.md"), REVIEWER);
    writeFileSync(join(dir, "notes.txt"), "---\nname: not-a-role\ntools: [read]\n---\n");
    writeFileSync(join(dir, "c-broken.md"), "---\nname: broken\n---\nNo tools.\n");
    const loaded = await loadRoles(dir);
    assert.deepEqual(loaded.roles.map((role) => role.name), ["reviewer", "scout"]);
    assert.equal(loaded.warnings.length, 1, "the tool-less role warns once");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("two files claiming one role name: the second is ignored and named, so file order never decides", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pivot-roles-dup-"));
  try {
    writeFileSync(join(dir, "a.md"), "---\nname: reviewer\ntools: [read]\n---\nA.\n");
    writeFileSync(join(dir, "b.md"), "---\nname: reviewer\ntools: [bash]\n---\nB.\n");
    const loaded = await loadRoles(dir);
    assert.equal(loaded.roles.length, 1);
    assert.deepEqual(loaded.roles[0]!.tools, ["read"]);
    assert.match(loaded.warnings.join("\n"), /already defined by .*a\.md/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an unreadable directory warns instead of throwing, so a Ticket still starts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pivot-roles-dir-"));
  try {
    const nested = join(dir, "agents");
    mkdirSync(nested);
    writeFileSync(join(nested, "r.md"), "---\nname: r\ntools: [read]\n---\nBody.\n");
    // A path that is a file, not a directory: readdir fails with ENOTDIR.
    const loaded = await loadRoles(join(nested, "r.md"));
    assert.deepEqual(loaded.roles, []);
    assert.equal(loaded.warnings.length, 1);
    assert.match(loaded.warnings[0]!, /cannot be read/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("specsOf carries the role into the contract, and omits an absent prompt or model rather than sending empty ones", () => {
  const withModel = roleFromText(REVIEWER, "reviewer", "/x/reviewer.md").role!;
  const plain = roleFromText("---\nname: scout\ntools: [read]\n---\nScout.\n", "scout", "/x/scout.md").role!;
  const specs = specsOf([withModel, plain]);
  assert.deepEqual(specs[0], {
    name: "reviewer",
    description: "Judges a claim against its acceptance criteria.",
    tools: ["read", "bash", "verdict"],
    maxTurns: 20,
    prompt: "You judge a claim. A finding names the file, the claim and the command that shows it.",
    model: { provider: "opencodex", modelId: "anthropic2/claude-sonnet-5-5" },
  });
  assert.equal("model" in specs[1]!, false, "an absent model is absent, not undefined: the harness reads presence");
});

test("formatRolesForPrompt lists each role by name and description, and says nothing when there are none", () => {
  const role = roleFromText(REVIEWER, "reviewer", "/x/reviewer.md").role!;
  assert.equal(formatRolesForPrompt([role]), "Roles you may delegate to:\n- reviewer: Judges a claim against its acceptance criteria.");
  assert.equal(formatRolesForPrompt([]), "");
});
