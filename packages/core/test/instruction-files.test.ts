import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { builtinExecutorInstructions } from "../src/builtin-executor.ts";
import { SELF_CHECK_TEXT } from "../src/builtin-self-check.ts";
import { MAIN_INSTRUCTIONS } from "../src/messages.ts";

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

// The core's wording was measured (ADR 0002, ADR 0013). A change to instructions/*.md must change these hashes in the same
// commit, so a wording change is always a visible, intended edit. Recompute with `node -e` over the exported constants.
const PINNED = {
  main: "a6b2d1632d343230f1a215c262b7dde4e779a799a26f0e2e9bd381b13869b265",
  executor: "0c11f05bacb0ae35d447a4b72c450c27230b37e30a206d5642b4a4a8f78ec81b",
  executorFanout: "86b41e8415201d6e3c2de4396aef9a4936890b10ceb460b485f89760c7411b1a",
  selfCheck: "c6087e6fe67f3015fcd82934c22417d0e42dede026883472a9220e5d014c75d6",
};

test("the core's instruction texts are exactly the pinned wording", () => {
  assert.equal(sha(MAIN_INSTRUCTIONS), PINNED.main);
  assert.equal(sha(builtinExecutorInstructions(false)), PINNED.executor);
  assert.equal(sha(builtinExecutorInstructions(true)), PINNED.executorFanout);
  assert.equal(sha(SELF_CHECK_TEXT), PINNED.selfCheck);
});

test("every instructions/*.md file ends with one newline, has no carriage return and no trailing blank line", () => {
  const dir = new URL("../instructions/", import.meta.url);
  const names = readdirSync(dir).filter((name) => name.endsWith(".md"));
  assert.deepEqual(names.sort(), ["executor.md", "fanout-handback.md", "main.md", "self-check.md"]);
  for (const name of names) {
    const text = readFileSync(new URL(name, dir), "utf8");
    assert.ok(text.endsWith("\n") && !text.endsWith("\n\n"), `${name} ends with exactly one newline`);
    assert.ok(!text.includes("\r"), `${name} has no carriage return`);
  }
});
