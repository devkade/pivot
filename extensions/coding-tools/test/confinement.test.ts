// Which conversations `write` and `edit` confine to their cwd: every one except an Executor's. The Executor and Main
// cases run end to end in `packages/core/test/executor-workdir.test.ts`; this pins a conversation with no Pivot role.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ToolRegistration } from "@earendil-works/pi-durable";
import { CORE_EXTENSION_NAMES } from "@pivot/extension-api";
import { confinedToWorkDir } from "../src/index.ts";

function probe(extensions: readonly string[]): { calls: number; run: (path: string) => Promise<boolean> } {
  const state = { calls: 0 };
  const execute = async () => {
    state.calls++;
    return { output: [] };
  };
  const inner = { name: "write", execute } as unknown as ToolRegistration;
  const wrapped = confinedToWorkDir(inner);
  const api = { agent: async () => ({ extensions: extensions.map((name) => ({ name })) }) };
  return {
    get calls() {
      return state.calls;
    },
    async run(path) {
      const result = (await wrapped.execute({ path } as never, api as never, {} as never)) as { isError?: boolean };
      return result.isError !== true;
    },
  };
}

test("a conversation with no Pivot role keeps write and edit inside its cwd", async () => {
  const tool = probe([]);
  assert.equal(await tool.run("/elsewhere/file.txt"), false);
  assert.equal(await tool.run("../file.txt"), false);
  assert.equal(await tool.run("inside.txt"), true);
  assert.equal(tool.calls, 1, "only the path inside the cwd reached the tool");
});

test("an Executor's write and edit pass any path through", async () => {
  const tool = probe([CORE_EXTENSION_NAMES.executor]);
  assert.equal(await tool.run("/elsewhere/file.txt"), true);
  assert.equal(await tool.run("../file.txt"), true);
  assert.equal(tool.calls, 2);
});
