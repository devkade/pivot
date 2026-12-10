// PR #451: a judged completion answers the latest follow-up even when its thread was not attached to the Ticket.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { threadKey } from "@pivot/extension-api";
import { waitForValue } from "@pivot/extension-api/testing";
import type { PlanInput } from "../src/api.ts";
import { call, parseReport, say, scripted, SOURCE, withPivot } from "./kit.ts";
import { profileExecutor } from "./recovery-kit.ts";

const PLAN: PlanInput = {
  goal: "Write the note",
  deliverables: [{ path: "note.txt", kind: "file" }],
  criteria: [{ id: "C1", statement: "The note exists", kind: "artifact", check: { path: "note.txt" } }],
  stop: "The note exists",
};

for (const judged of [false, true]) {
  test(`${judged ? "judged" : "ordinary"} completion replies in the latest unattached follow-up thread`, { timeout: 30_000 }, async () => {
    const followThread = threadKey("fake:thread:follow-up");
    const main = scripted((last) => {
      const report = parseReport(last.text);
      return report ? call("reply", { threadKey: followThread, text: report.body }) : say("");
    });
    const workRoot = mkdtempSync(join(tmpdir(), "pivot-plan-routing-work-"));
    const executor = { ...profileExecutor({ submit: false }).extension, agentProfile: () => ({ extensions: [], prompt: "Wait for the result.", workDir: workRoot }) };
    await withPivot({ main, executor, planApproval: "off" }, async (pivot) => {
      const trigger = await pivot.messenger.emit({ text: PLAN.goal });
      await pivot.probe.mainIdle();
      const { ticketId, startThread } = await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: PLAN.goal, ...(judged ? { plan: PLAN } : {}) });
      const running = await waitForValue(async () => {
        const view = await pivot.core.read({ kind: "ticket", ticketId });
        return view?.assignments === 1 && view.workingDir !== undefined ? view : undefined;
      }, "the Assignment to start");
      assert.ok(running.workingDir);
      const follow = await pivot.messenger.emit({ text: `send the result here for {thread:${startThread}}`, inThread: followThread });
      await pivot.probe.mainIdle();
      const delivered = await pivot.core.deliver({ ticketId, source: SOURCE, triggerId: follow.triggerId, attachThread: false });
      assert.equal(delivered.attached, false);
      assert.ok(!(await pivot.core.read({ kind: "ticket", ticketId }))?.threads.includes(followThread));
      if (judged) {
        const rejected = await pivot.core.report({ ticketId, state: "ready", text: "Ready before the file exists" });
        assert.equal(rejected.result, "rejected");
        assert.equal(rejected.stage, "open");
        await pivot.probe.mainIdle();
        assert.deepEqual(pivot.messenger.posts(followThread), []);
      }
      writeFileSync(join(running.workingDir, "note.txt"), "done");
      assert.deepEqual(await pivot.core.report({ ticketId, state: "ready", text: "The note is ready", evidence: "note.txt exists" }), { result: "accepted", stage: "completed" });
      await pivot.probe.mainIdle();
      assert.equal((await pivot.core.read({ kind: "ticket", ticketId }))?.status, "completed");
      assert.deepEqual(pivot.messenger.posts(followThread).map((post) => post.text), ["The note is ready"]);
      assert.ok(main.calls.some((last) => last.role === "toolResult" && last.text.endsWith(" is sent")));
      assert.match(main.calls.find((last) => parseReport(last.text))!.text, /latest message from fake:thread:follow-up/);
    });
  });
}
