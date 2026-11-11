import assert from "node:assert/strict";
import type { ExecutorContext, ExtensionCore } from "../context.ts";
import { profilePrompt } from "../executor.ts";
import { definePivotExtension, type ExecutorExtension } from "../extension.ts";
import type { Report } from "../report.ts";
import { makeAssignment } from "./builders.ts";
import { deferred, registerContract, type ContractCase } from "./contract.ts";
import type { ReportDraft, ScriptOptions } from "./fake-executor.ts";

// What a test needs to steer the executor behind an adapter. For the fake it scripts reports; for the Durable Executor
// it scripts the faux model's tool calls.
export interface ExecutorDriver {
  // The next run for the Ticket (its `start`, then each `deliver`) ends with these Reports, in order.
  script(ticketId: string, reports: readonly ReportDraft[], options?: ScriptOptions): void;
  // Resolves when every started run has reported everything or was stopped.
  settle(): Promise<void>;
}

export interface ExecutorContractAdapter {
  readonly extension: ExecutorExtension;
  readonly driver: ExecutorDriver;
  // Builds the context handed to the extension; default is `{ core }`. An adapter whose extension drives the core's conversation
  // supplies one with a conversation handle.
  contextFor?(core: ExtensionCore): ExecutorContext;
  // A new extension object over the same backing state (the core's conversation, or wherever the executor runs), as after
  // a crash or an in-process reopen: the old object's memory is gone. Omit it when the adapter cannot model that.
  restart?(): Promise<ExecutorExtension>;
  dispose?(): Promise<void> | void;
}

export type MakeExecutorAdapter = () => ExecutorContractAdapter | Promise<ExecutorContractAdapter>;

async function inAdapter(
  makeAdapter: MakeExecutorAdapter,
  body: (adapter: ExecutorContractAdapter, context: ExecutorContext, reports: Report[]) => Promise<void>,
): Promise<void> {
  const adapter = await makeAdapter();
  const reports: Report[] = [];
  const core: ExtensionCore = {
    async report(report) {
      reports.push(report);
    },
  };
  const context = adapter.contextFor?.(core) ?? { core };
  try {
    await body(adapter, context, reports);
  } finally {
    await adapter.dispose?.();
  }
}

export function executorContractCases(makeAdapter: MakeExecutorAdapter): readonly ContractCase[] {
  const ready: ReportDraft = { state: "ready", text: "done", evidence: "checked" };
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
          adapter.driver.script("t1", [{ state: "progress", text: "halfway" }]);
          adapter.driver.script("t1", [ready]);
          await adapter.extension.start(makeAssignment({ ticketId: "t1" }), context);
          await adapter.driver.settle();
          assert.deepEqual(reports.map((r) => r.state), ["progress"]);
          await adapter.extension.deliver("t1", "also check the tests", context, { key: "d1" });
          await adapter.driver.settle();
          assert.deepEqual(reports.map((r) => r.state), ["progress", "ready"]);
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
          adapter.driver.script("t1", [{ state: "progress", text: "halfway" }]);
          adapter.driver.script("t1", [ready]);
          adapter.driver.script("t1", [ready]);
          await adapter.extension.start(makeAssignment({ ticketId: "t1" }), context);
          await adapter.driver.settle();
          await adapter.extension.deliver("t1", "again", context, { key: "d1" });
          await adapter.extension.deliver("t1", "again", context, { key: "d1" });
          await adapter.driver.settle();
          assert.deepEqual(reports.map((r) => r.state), ["progress", "ready"]);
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
          adapter.driver.script("t1", [{ state: "progress", text: "halfway" }]);
          adapter.driver.script("t1", [ready]);
          adapter.driver.script("t1", [ready]);
          await adapter.extension.start(makeAssignment({ ticketId: "t1" }), context);
          await adapter.driver.settle();
          await adapter.extension.deliver("t1", "again", context, { key: "d1" });
          const reopened = await restart.call(adapter);
          await reopened.deliver("t1", "again", context, { key: "d1" });
          await adapter.driver.settle();
          assert.deepEqual(reports.map((r) => r.state), ["progress", "ready"]);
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
