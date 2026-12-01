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

test("the core's job-end input is not a person request, and a person's text that only mentions a job is", () => {
  const ends = ["[job 3 finished] exit 0\nlast lines: ok", "[job a1 killed] timeout", "[job 7 lost] the process is gone and wrote no exit code"];
  assert.deepEqual(personRequests(ends), []);
  assert.deepEqual(personRequests(["Please rerun [job 3 finished] for me."]), ["Please rerun [job 3 finished] for me."]);
});
