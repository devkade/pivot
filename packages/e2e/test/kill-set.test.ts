import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { killSetOf, MERGE_SET, soakOnly } from "./kill-set.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const files = (readdirSync(HERE, { recursive: true }) as string[]).filter((f) => f.endsWith(".ts")).map((f) => join(HERE, f));
const text = new Map(files.map((f) => [f, readFileSync(f, "utf8")]));

test("PIVOT_KILL_SET unset or all runs every kill test, as before the merge set existed", () => {
  assert.equal(killSetOf(undefined), "all");
  assert.equal(killSetOf(""), "all");
  assert.equal(killSetOf("all"), "all");
  for (const id of ["K-R3a", "KF1", "W0", "CP-D2", "cascade", ...MERGE_SET.keys()]) assert.equal(soakOnly(id, "all"), false, id);
});

test("PIVOT_KILL_SET=merge runs the merge set and skips the rest as soak only", () => {
  assert.equal(killSetOf("merge"), "merge");
  for (const id of MERGE_SET.keys()) assert.equal(soakOnly(id, "merge"), false, id);
  for (const id of ["K-R3a", "KF1", "W0", "CP-D2", "cascade", "RL-at"]) assert.match(String(soakOnly(id, "merge")), /soak only/, id);
});

test("an unknown PIVOT_KILL_SET is refused rather than read as all", () => {
  assert.throws(() => killSetOf("fast"), /PIVOT_KILL_SET must be/);
});

test("every merge-set id names a kill test that asks soakOnly, so a rename cannot drop it silently", () => {
  for (const id of MERGE_SET.keys()) {
    const tableRow = new RegExp(`id: "${id}[ "]`);
    const direct = `soakOnly("${id}")`;
    const found = files.filter((f) => !f.endsWith("kill-set.ts") && (tableRow.test(text.get(f)!) || text.get(f)!.includes(direct)));
    assert.ok(found.length > 0, `${id} is in MERGE_SET but no kill test or table row carries it`);
  }
});

test("every kill test file is gated by soakOnly, directly or through its suite's runner", () => {
  for (const file of files.filter((f) => f.endsWith(".kill.test.ts"))) {
    const own = text.get(file)!;
    const runner = join(dirname(file), "kill-points.ts");
    const gated = own.includes("soakOnly(") || (own.includes('from "./kill-points.ts"') && (text.get(runner) ?? "").includes("soakOnly("));
    assert.ok(gated, `${file} runs kill tests that PIVOT_KILL_SET cannot skip`);
  }
});
