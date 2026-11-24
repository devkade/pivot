import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { personRequests } from "../src/requests.ts";

const corePrompt = (name: string): string => readFileSync(new URL(`../../../packages/core/prompts/${name}.md`, import.meta.url), "utf8").trim();

test("the core's self-check text appended to a request is stripped, whatever its current wording", () => {
  assert.deepEqual(personRequests([`Write hello.txt.\n\n${corePrompt("self-check")}`]), ["Write hello.txt."]);
});

test("the core's nudge and continue prompts are not person requests", () => {
  assert.deepEqual(personRequests([corePrompt("self-check-nudge"), corePrompt("self-check-continue")]), []);
});
