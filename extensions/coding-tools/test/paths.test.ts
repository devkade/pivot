// No coding tool limits paths, in any role or in a conversation with no Pivot role (the owner, 2026-12-04): nothing
// wraps write or edit, so what runs is the tool as pi-durable ships it. Main's and an Executor's writes outside their
// cwd run end to end in packages/core/test/executor-workdir.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakeHostServices } from "@pivot/extension-api/testing";
import { pivotExtension } from "../src/index.ts";

test("write and edit reach the conversation unwrapped, whatever its role", () => {
  for (const tool of ["write", "edit"] as const) {
    const durable = pivotExtension.create({ tool }, createFakeHostServices({ entryId: `tool-${tool}` })).agent!.durable as { wraps?: readonly unknown[]; tools?: readonly { name: string }[] };
    assert.deepEqual(durable.tools?.map((t) => t.name), [tool]);
    assert.equal(durable.wraps?.length ?? 0, 0, `${tool} has no wrapper that could refuse a path`);
  }
});
