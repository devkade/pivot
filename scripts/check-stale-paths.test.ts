import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { checkTree, scan } from "./check-stale-paths.ts";

const temp = await mkdtemp(join(tmpdir(), "pivot-stale-paths-"));
after(() => rm(temp, { recursive: true, force: true }));

let counter = 0;
async function tree(files: Record<string, string>): Promise<string> {
  const root = join(temp, `root-${counter++}`);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
}

test("a document that still sends state to bot/ is reported, with its line", () => {
  const { offenders } = scan([{ path: "docs/how.md", text: "line one\nthe database is `bot/pivot.sqlite` now\n" }]);
  assert.equal(offenders.length, 1);
  assert.equal(offenders[0]?.file, "docs/how.md");
  assert.equal(offenders[0]?.line, 2);
  assert.equal(offenders[0]?.rule, "S1");
});

test("each rule fires on its own token, once per line even when several match", () => {
  const text = ["moved to bot/state", "a Ticket works in agent/work/42", "Main reads SOUL.md and MAIN.md", "the log is bot/logs/pivot.out.log"].join("\n");
  const rules = scan([{ path: "notes.md", text }]).offenders.map((offender) => offender.rule);
  assert.deepEqual(rules, ["S2", "S3", "S1"], "one offender per line, in line order");
});

test("the files that are about the old layout are allowed: the record, the ADR, the migration, the tests, the fixtures", () => {
  const paths = [
    ".scratch/layout/issues/02-move-the-paths-and-migrate-a-home.md",
    "docs/adr/0014-the-home-is-split-by-role-and-each-role-reads-its-own-agents-md.md",
    "packages/host/src/migrate.ts",
    "packages/host/src/home-layout.ts",
    "packages/host/test/migrate.test.ts",
    ".agents/skills/verify-pivot/fixtures/instructions/bot/AGENTS.md",
    "scripts/check-stale-paths.ts",
  ];
  const files = paths.map((path) => ({ path, text: "bot/pivot.sqlite, agent/work, SOUL.md, MAIN.md, EXECUTOR.md" }));
  assert.deepEqual(scan(files).offenders, []);
});

test("only text files are scanned, and node_modules, .git and .re0 are skipped", async () => {
  const root = await tree({
    "docs/notes.md": "bot/pivot.sqlite",
    "docs/data.bin": "bot/pivot.sqlite",
    "node_modules/pkg/readme.md": "bot/pivot.sqlite",
    ".re0/history.md": "bot/pivot.sqlite",
    "src/app.ts": "// the database used to be bot/pivot.sqlite\n",
  });
  const { offenders, scanned } = await checkTree(root);
  assert.deepEqual(
    offenders.map((offender) => offender.file),
    ["docs/notes.md", "src/app.ts"],
    "the binary, the dependency, the historical notes and a .re0 file are not this repo's documents",
  );
  assert.equal(scanned, 2);
});

test("this repository has no stale paths today (the gate)", async () => {
  const result = await checkTree();
  assert.deepEqual(result.offenders, [], "fix the document, or add its path to ALLOWED with a reason");
  assert.ok(result.scanned > 100, `the walk found ${result.scanned} files; a broken walk would pass silently`);
});
