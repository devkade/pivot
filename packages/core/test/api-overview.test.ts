// Pins the overview's core API list to the `Core` interface, so a member added, renamed or removed on either side
// fails here instead of drifting (the list once named a `handback` the code never had).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const API_PATH = new URL("../src/api.ts", import.meta.url);
const OVERVIEW_PATH = new URL("../../../docs/architecture/overview.md", import.meta.url);
const OVERVIEW_SENTENCE = "Every caller outside the core uses one core API";

test("the overview lists exactly the members of the Core interface in packages/core/src/api.ts", () => {
  const api = readFileSync(API_PATH, "utf8");
  const body = /^export interface Core \{\n([\s\S]*?)^\}/m.exec(api)?.[1];
  assert.ok(body !== undefined, "api.ts declares `export interface Core {`");
  const members = [...body.matchAll(/^ {2}(\w+)\s*(?:<[^>]*>)?\(/gm)].map((match) => match[1]!);

  const line = readFileSync(OVERVIEW_PATH, "utf8").split("\n").find((candidate) => candidate.startsWith(OVERVIEW_SENTENCE));
  assert.ok(line !== undefined, `overview.md has a line starting "${OVERVIEW_SENTENCE}"`);
  // The list's names are the backticked identifiers that start lowercase; `Core`, `StallKind` and paths are not members.
  const listed = [...line.matchAll(/`([a-z]\w*)`/g)].map((match) => match[1]!);

  assert.ok(members.length > 0, "the Core interface has members");
  assert.deepEqual([...listed].sort(), [...members].sort());
});
