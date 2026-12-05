import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { e2eArgs } from "./test-e2e.ts";

const root = new URL("..", import.meta.url).pathname;

// `npm run test:e2e -- <flags>` appends the flags to the package script's own command line, so they arrive at
// `scripts/test-e2e.ts` as bare arguments with no `--` of their own. The script refused them and the suite never ran.
test("the arguments `npm run test:e2e -- <flags>` forwards are accepted, not refused", () => {
  const scripts = (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts;
  assert.match(scripts["test:e2e"] ?? "", /machine-slot\.ts "node scripts\/test-e2e\.ts"/, "test:e2e goes through the slot");

  // The slots's own `main` joins its argv onto the command, so what reaches this script is exactly what npm appended.
  for (const argv of [["--test-shard=1/2"], ["--test-concurrency=2", "--test-timeout=1000"], ["--", "--test-shard=1/2"]]) {
    const parsed = e2eArgs(argv);
    assert.equal(parsed.error, undefined, `${argv.join(" ")} was refused: ${parsed.error}`);
    assert.deepEqual([...parsed.passthrough], argv[0] === "--" ? ["--test-shard=1/2"] : argv);
  }
  // The documented form with no flags at all still runs everything.
  assert.deepEqual([...e2eArgs([]).passthrough], []);
});

test("a bare argument that is not a node --test flag is refused, and names it", () => {
  const refused = e2eArgs(["--list"]);
  assert.match(refused.error ?? "", /only node --test flags/);
  assert.match(refused.error ?? "", /--list/);
});
