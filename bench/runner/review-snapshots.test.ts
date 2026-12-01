import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import type { ToolRegistration, ToolExecutionApi } from "@earendil-works/pi-durable";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { reviewSnapshotExtension, reviewReading } from "./review-snapshots.ts";

const head = `review fail ${"a".repeat(64)}`;
const fail = { output: [{ type: "text" as const, text: `${head}\nThe reviewer failed the work. Defects:\nD1. Evidence.` }] };

test("review wrapper saves different artifact bytes on either side without changing the result", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bench-review-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cwd = await realpath(await mkdtemp(join(root, "workspace-")));
  const link = join(root, "ticket");
  const capture = join(root, "capture");
  await symlink(cwd, link);
  await writeFile(join(cwd, "output.txt"), "before\n");
  const wrapper = reviewSnapshotExtension(cwd, capture).wraps?.[0];
  assert.ok(wrapper !== undefined && "tool" in wrapper);
  const tool: ToolRegistration = {
    name: "review", description: "fixture", parameters: { type: "object" },
    async execute() {
      await writeFile(join(cwd, "output.txt"), "after\n");
      return fail;
    },
  };
  const wrapped = wrapper.wrap(tool);
  assert.equal(wrapped.executionMode, "sequential");
  const api = { env: { cwd: link }, taskId: 7, conversationId: 9, callId: "r1" } as ToolExecutionApi;
  assert.equal(await wrapped.execute({}, api, BACKGROUND_CONTEXT), fail);
  for (const side of ["before", "after"]) {
    assert.equal(execFileSync("tar", ["-xOf", join(capture, `7-${side}.tar`), "./output.txt"], { encoding: "utf8" }), `${side}\n`);
  }
  const { id, verdict, text } = JSON.parse(await readFile(join(capture, "7.json"), "utf8"));
  assert.deepEqual({ id, verdict, text }, { id: "7", verdict: "fail", text: fail.output[0]?.text });
});

test("synthetic review failure is infrastructure, not a witnessed defect", () => {
  assert.equal(reviewReading(fail).verdict, "fail");
  assert.equal(reviewReading({ output: [{ type: "text", text: `${head}\nThe reviewer failed the work. Defects:\n- The reviewer ended without a verdict. - no successful \`verdict\` call in the reviewer's transcript` }] }).verdict, "no_verdict");
  assert.equal(reviewReading({ output: [{ type: "text", text: `review none ${"a".repeat(64)}\nThe reviewer ended without a verdict: no successful \`verdict\` call in its transcript. This review judged nothing and is not counted. Call \`review\` again.` }] }).verdict, "no_verdict");
  assert.equal(reviewReading({ ...fail, isError: true }).verdict, "no_verdict");
  assert.equal(reviewReading({ output: [{ type: "text", text: "review refused: this Ticket has had 3 reviews" }], isError: true }).verdict, "refused");
  assert.equal(reviewReading({ output: [{ type: "text", text: "review refused: this request has had 3 reviews with a verdict, which is the limit (3)." }], isError: true }).verdict, "refused");
  assert.equal(reviewReading({ output: [{ type: "text", text: "review refused: the reviewer ended without a verdict 3 times on this request, which is the limit (3)." }], isError: true }).verdict, "refused");
});
