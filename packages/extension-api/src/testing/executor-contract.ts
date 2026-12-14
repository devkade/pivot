import assert from "node:assert/strict";
import type { ExecutorContext, ExecutorCore } from "../context.ts";
import { profilePrompt } from "../executor.ts";
import { definePivotExtension } from "../extension.ts";
import type { Report } from "../report.ts";
import { makeAssignment } from "./builders.ts";
import { deferred, registerContract, type ContractCase } from "./contract.ts";
import type { ExecutorContractAdapter, MakeExecutorAdapter, ReportDraft } from "./executor-adapter.ts";
import { createMemoryClaimStore } from "./fake-executor.ts";

// A fake root every test shares, named only so a path reads like a real one; no case depends on the directory existing.
const FAKE_WORK_ROOT = "/fake/agent/tickets";

async function inAdapter(
  makeAdapter: MakeExecutorAdapter,
  body: (adapter: ExecutorContractAdapter, context: ExecutorContext, reports: Report[]) => Promise<void>,
): Promise<void> {
  const adapter = await makeAdapter();
  const reports: Report[] = [];
  const core: ExecutorCore = {
    async report(report) {
      reports.push(report);
    },
    async progress() {
      return "relayed";
    },
  };
  const ticketId = "t1";
  const context = adapter.contextFor?.(core, ticketId) ?? {
    core,
    workDir: `${FAKE_WORK_ROOT}/${ticketId}`,
    ticketId,
    claim: createMemoryClaimStore(),
  };
  try {
    await body(adapter, context, reports);
  } finally {
    await adapter.dispose?.();
  }
}


export function executorContractCases(makeAdapter: MakeExecutorAdapter): readonly ContractCase[] {
  const ready: ReportDraft = { state: "ready", text: "done", evidence: "checked" };
  // A Report that is not `progress`: a run that only sent progress has not reported, so the loop asks it again, and these
  // cases are about deliveries arriving once (ticket 4d1a98966bb7e16e).
  const idle: ReportDraft = { state: "idle", text: "halfway" };
  return [
    {
      name: "is an executor extension with a name and a description",
      async run() {
        const { extension } = await makeAdapter();
        assert.equal(extension.kind, "executor");
        assert.equal(definePivotExtension(extension), extension);
        assert.ok(extension.description.trim() !== "", "Main reads the description to choose an Executor");
      },
    },
    {
      name: "names a count limit of Tickets the core may start on it at once",
      async run() {
        const { extension } = await makeAdapter();
        assert.ok(Number.isFinite(extension.maxSessions) || extension.maxSessions === Number.POSITIVE_INFINITY, "maxSessions is a count, counted by the core, never by the extension");
        assert.ok(extension.maxSessions > 0, "a limit of zero could never start a Ticket");
      },
    },
    {
      name: "every call gets a work directory and an id for its own Ticket, named only through this context",
      run: () =>
        inAdapter(makeAdapter, async (_adapter, context) => {
          assert.equal(typeof context.workDir, "string");
          assert.ok(context.workDir.length > 0, "an Executor without a workDir has nowhere safe to write");
          assert.equal(context.ticketId, "t1");
        }),
    },
    {
      name: "a claim needs a summary and either an artifact or a command; an empty one is refused",
      run: () =>
        inAdapter(makeAdapter, async (_adapter, context) => {
          await assert.rejects(context.claim.put({ assignment: 1, evidence: { summary: "" }, at: 0 }), "a claim with no summary carries nothing a person could read");
          await assert.rejects(
            context.claim.put({ assignment: 1, evidence: { summary: "done" }, at: 0 }),
            "a claim with neither an artifact nor a command carries nothing a person could check",
          );
          assert.equal(await context.claim.read(1), undefined);
          await context.claim.put({ assignment: 1, evidence: { summary: "done", command: { run: "test", result: "pass" } }, at: 0 });
          assert.equal((await context.claim.read(1))?.evidence.summary, "done");
        }),
    },
    {
      name: "a progress signal resolves to relayed, throttled or ignored and never throws",
      run: () =>
        inAdapter(makeAdapter, async (_adapter, context) => {
          const outcome = await context.core.progress({ text: "The build identified a compatibility issue; keeping the existing reader." });
          assert.ok(["relayed", "throttled", "ignored"].includes(outcome));
        }),
    },
    {
      name: "reconcile, if the extension has one, resolves for an empty list of open Tickets",
      async run() {
        const { extension } = await makeAdapter();
        if (!extension.reconcile) return { skip: "this extension has no pane to reconcile" };
        await extension.reconcile({ openTickets: [], workDirOf: (ticketId) => `${FAKE_WORK_ROOT}/${ticketId}` });
      },
    },
    {
      name: "is either a conversation executor (a complete agentProfile) or an external one (no agentProfile, no conversation)",
      async run() {
        const { extension } = await makeAdapter();
        const profile = extension.agentProfile?.(makeAssignment({ ticketId: "t1" }));
        if (extension.agentProfile === undefined) {
          assert.equal(profile, undefined, "an external executor declares no profile, so the core makes it no conversation");
          return;
        }
        assert.ok(profile, "a conversation executor returns a profile for an Assignment");
        assert.ok(profilePrompt(profile).trim() !== "", "a profile says how the session works");
        assert.ok(profile.workDir !== "", "a profile names the work directory");
      },
    },
    {
      name: "preserves question/1 context and both sides of every choice through core.report",
      run: () =>
        inAdapter(makeAdapter, async (adapter, context, reports) => {
          const draft: ReportDraft = {
            state: "blocked",
            text: "The export is ready for a format decision.",
            context: {
              version: "question/1",
              goal: "Export all orders for the accounting team.",
              progress: "I verified the totals against the ledger.",
              issue: "The importer needs one format before I can publish the file.",
              evidence: "The sample spreadsheet stripped leading zeroes from order ids.",
              recommendation: "Choose JSON to preserve identifiers without extra setup.",
            },
            interview: { questions: [{ text: "Which export format should I publish?", options: [
              { key: "json", label: "JSON", result: "Write typed records", pros: "Preserves ids", cons: "Requires an importer", recommended: true },
              { key: "csv", label: "CSV", result: "Write comma-separated rows", pros: "Opens directly", cons: "May truncate order ids" },
            ] }] },
          };
          adapter.driver.script("t1", [draft]);
          await adapter.extension.start(makeAssignment({ ticketId: "t1" }), context);
          await adapter.driver.settle();
          assert.deepEqual(reports, [{ ticketId: "t1", ...draft }]);
        }),
    },
    {
      name: "start resolves while the run is still going and Ready arrives later through core.report",
      run: () =>
        inAdapter(makeAdapter, async (adapter, context, reports) => {
          const gate = deferred();
          adapter.driver.script("t1", [ready], { gate: gate.promise });
          await adapter.extension.start(makeAssignment({ ticketId: "t1" }), context);
          assert.deepEqual(reports, []);
          gate.resolve();
          await adapter.driver.settle();
          assert.deepEqual(reports, [{ ticketId: "t1", ...ready }]);
        }),
    },
    {
      name: "tags every Report with the Ticket of its Assignment",
      run: () =>
        inAdapter(makeAdapter, async (adapter, context, reports) => {
          adapter.driver.script("t1", [{ state: "ready", text: "one" }]);
          adapter.driver.script("t2", [{ state: "ready", text: "two" }]);
          await adapter.extension.start(makeAssignment({ ticketId: "t1", brief: "first" }), context);
          await adapter.extension.start(makeAssignment({ ticketId: "t2", brief: "second" }), context);
          await adapter.driver.settle();
          const byTicket = new Map(reports.map((r) => [r.ticketId, r.text]));
          assert.equal(reports.length, 2);
          assert.equal(byTicket.get("t1"), "one");
          assert.equal(byTicket.get("t2"), "two");
        }),
    },
    {
      name: "deliver runs the session again and its Reports arrive",
      run: () =>
        inAdapter(makeAdapter, async (adapter, context, reports) => {
          adapter.driver.script("t1", [idle]);
          adapter.driver.script("t1", [ready]);
          await adapter.extension.start(makeAssignment({ ticketId: "t1" }), context);
          await adapter.driver.settle();
          assert.deepEqual(reports.map((r) => r.state), ["idle"]);
          await adapter.extension.deliver("t1", "also check the tests", context, { key: "d1" });
          await adapter.driver.settle();
          assert.deepEqual(reports.map((r) => r.state), ["idle", "ready"]);
          assert.ok(reports.every((r) => r.ticketId === "t1"));
        }),
    },
    {
      name: "starting the same Assignment again does not run it twice",
      run: () =>
        inAdapter(makeAdapter, async (adapter, context, reports) => {
          adapter.driver.script("t1", [ready]);
          adapter.driver.script("t1", [ready]);
          const assignment = makeAssignment({ ticketId: "t1" });
          await adapter.extension.start(assignment, context);
          await adapter.extension.start(assignment, context);
          await adapter.driver.settle();
          assert.equal(reports.filter((r) => r.state === "ready").length, 1);
        }),
    },
    {
      name: "start called again for the same Assignment on a new extension object runs it once and re-attaches",
      run: () =>
        inAdapter(makeAdapter, async (adapter, context, reports) => {
          const restart = adapter.restart;
          if (!restart) return;
          const gate = deferred();
          adapter.driver.script("t1", [ready], { gate: gate.promise });
          adapter.driver.script("t1", [ready]);
          const assignment = makeAssignment({ ticketId: "t1" });
          await adapter.extension.start(assignment, context);
          const reopened = await restart.call(adapter);
          await reopened.start(assignment, context);
          gate.resolve();
          await adapter.driver.settle();
          assert.deepEqual(reports, [{ ticketId: "t1", ...ready }]);
        }),
    },
    {
      name: "deliver with the same key twice runs the delivery once",
      run: () =>
        inAdapter(makeAdapter, async (adapter, context, reports) => {
          adapter.driver.script("t1", [idle]);
          adapter.driver.script("t1", [ready]);
          adapter.driver.script("t1", [ready]);
          await adapter.extension.start(makeAssignment({ ticketId: "t1" }), context);
          await adapter.driver.settle();
          await adapter.extension.deliver("t1", "again", context, { key: "d1" });
          await adapter.extension.deliver("t1", "again", context, { key: "d1" });
          await adapter.driver.settle();
          assert.deepEqual(reports.map((r) => r.state), ["idle", "ready"]);
        }),
    },
    {
      name: "start with a higher number for the same Ticket is a new Assignment, start with the same number again is not",
      run: () =>
        inAdapter(makeAdapter, async (adapter, context, reports) => {
          adapter.driver.script("t1", [{ state: "ready", text: "one" }]);
          adapter.driver.script("t1", [{ state: "ready", text: "two" }]);
          adapter.driver.script("t1", [{ state: "ready", text: "three" }]);
          await adapter.extension.start(makeAssignment({ ticketId: "t1", number: 1 }), context);
          await adapter.driver.settle();
          const second = makeAssignment({ ticketId: "t1", number: 2, reason: "resume", brief: "go on" });
          await adapter.extension.start(second, context);
          await adapter.extension.start(second, context);
          await adapter.driver.settle();
          assert.deepEqual(reports.map((r) => r.text), ["one", "two"]);
        }),
    },
    {
      name: "deliver after a restart (new extension object) with the same key does not run twice",
      run: () =>
        inAdapter(makeAdapter, async (adapter, context, reports) => {
          const restart = adapter.restart;
          if (!restart) return;
          adapter.driver.script("t1", [idle]);
          adapter.driver.script("t1", [ready]);
          adapter.driver.script("t1", [ready]);
          await adapter.extension.start(makeAssignment({ ticketId: "t1" }), context);
          await adapter.driver.settle();
          await adapter.extension.deliver("t1", "again", context, { key: "d1" });
          const reopened = await restart.call(adapter);
          await reopened.deliver("t1", "again", context, { key: "d1" });
          await adapter.driver.settle();
          assert.deepEqual(reports.map((r) => r.state), ["idle", "ready"]);
        }),
    },
    {
      name: "deliver never injects into a run that is still going: two distinct deliveries report in order afterward",
      run: () =>
        inAdapter(makeAdapter, async (adapter, context, reports) => {
          const { extension } = adapter;
          // A conversation executor may join the running turn: whether it does is the person's `input.mode`, handed to it as
          // `Delivery.whenBusy`, so ordering a delivery behind a run is the pane's rule alone.
          if (extension.agentProfile !== undefined) return;
          const gate = deferred();
          // Regression for #75: two distinct deliveries must not collapse into one pending run.
          adapter.driver.script("t1", [{ state: "idle", text: "start" }], { gate: gate.promise });
          adapter.driver.script("t1", [{ state: "idle", text: "d1" }]);
          adapter.driver.script("t1", [{ state: "ready", text: "d2" }]);
          await extension.start(makeAssignment({ ticketId: "t1" }), context);
          await extension.deliver("t1", "first follow-up", context, { key: "d1" });
          await extension.deliver("t1", "second follow-up", context, { key: "d2" });
          assert.equal(reports.length, 0, "neither delivery reports while the first run is still going");
          gate.resolve();
          await adapter.driver.settle();
          assert.deepEqual(reports.map((r) => r.text), ["start", "d1", "d2"]);
        }),
    },
    {
      name: "no Report begins after stop resolves, and stop is idempotent",
      run: () =>
        inAdapter(makeAdapter, async (adapter, context, reports) => {
          const gate = deferred();
          adapter.driver.script("t1", [ready], { gate: gate.promise });
          await adapter.extension.start(makeAssignment({ ticketId: "t1" }), context);
          await adapter.extension.stop("t1", context);
          await adapter.extension.stop("t1", context);
          gate.resolve();
          await adapter.driver.settle();
          assert.deepEqual(reports, []);
          await adapter.extension.stop("never-started", context);
        }),
    },
  ];
}

export function runExecutorContract(makeAdapter: MakeExecutorAdapter, name = "executor contract"): void {
  registerContract(name, executorContractCases(makeAdapter));
}
