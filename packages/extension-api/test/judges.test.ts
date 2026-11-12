// 09: the two judgement seams are a place, no implementation, no caller. `tsc` is the shape check (StartJudge,
// CompletionJudge, Binding and CompletionVerdict compile and export); this file is the "no caller" check.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { entryId } from "../src/index.ts";
import type { Binding, CompletionJudge, CompletionVerdict, StartJudge } from "../src/index.ts";

function* tsFiles(dir: string): Generator<string> {
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, name.name);
    if (name.isDirectory()) yield* tsFiles(path);
    else if (name.isFile() && name.name.endsWith(".ts")) yield path;
  }
}

test("StartJudge and CompletionJudge export from the package, with no caller yet", () => {
  // Compiles only if the types exist and match sketch.ts's shapes (admit/judge, observe/Binding/CompletionVerdict).
  const judge: StartJudge = {
    kind: "start",
    admit: () => "maybe",
    judge: async () => "defer",
  };
  const binding: Binding = { entry: entryId("x"), ref: "r", since: 0 };
  const verdict: CompletionVerdict = { kind: "open" };
  const completion: CompletionJudge = { kind: "completion", observe: async () => verdict };
  assert.equal(judge.kind, "start");
  assert.equal(completion.kind, "completion");
  assert.equal(binding.ref, "r");
});

test("nothing under packages/core/src names StartJudge or CompletionJudge", () => {
  const coreSrc = new URL("../../core/src/", import.meta.url).pathname;
  const offenders: string[] = [];
  for (const file of tsFiles(coreSrc)) {
    const text = readFileSync(file, "utf8");
    if (/\bStartJudge\b|\bCompletionJudge\b/.test(text)) offenders.push(file);
  }
  assert.deepEqual(offenders, [], `the core must hold no caller of either judge seam: ${offenders.join(", ")}`);
});
