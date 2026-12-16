import { spawn } from "node:child_process";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import type { PivotEvent } from "@pivot/core";
import { definePivotExtensionFacet } from "@pivot/extension-api/chord";
import { createFakeExecutor, createFakeMessenger } from "@pivot/extension-api/testing";
import { startPivotHost } from "../src/assemble.ts";
import { lifecycleLine } from "../src/lifecycle-log.ts";
import { call, fauxModels, parseTrigger, say, scripted, withTimeout } from "./kit.ts";

export function runScript(script: string, env: Record<string, string>) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [script], { env: { PATH: process.env.PATH ?? "", ...env } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

export const ASK = "person-test request text that must never reach a log line";
export const RESULT = "person-test result text that must never reach a log line";
export const CHATTER = "person-test chatter that must never reach a log line";

interface EventLog {
  readonly events: PivotEvent[];
  readonly lines: string[];
  push(event: PivotEvent): void;
  waitFor(predicate: (event: PivotEvent) => boolean, what: string): Promise<PivotEvent>;
}

function eventLog(): EventLog {
  const events: PivotEvent[] = [];
  const lines: string[] = [];
  const waiters: { predicate: (event: PivotEvent) => boolean; resolve: (event: PivotEvent) => void }[] = [];
  return {
    events,
    lines,
    push(event) {
      events.push(event);
      lines.push(lifecycleLine(event));
      for (const waiter of [...waiters]) {
        if (waiter.predicate(event)) {
          waiters.splice(waiters.indexOf(waiter), 1);
          waiter.resolve(event);
        }
      }
    },
    waitFor(predicate, what) {
      const seen = events.find(predicate);
      if (seen) return Promise.resolve(seen);
      return withTimeout(new Promise<PivotEvent>((resolve) => waiters.push({ predicate, resolve })), what);
    },
  };
}

const REPORT = /^\[report ticket (\S+)\] state: \w+; reply in thread (\S+)\n(?:reportRef=\S+ threadKey=\S+\n)?([^\n]*)/;

export interface Populated {
  readonly log: EventLog;
  // Completed Ticket, open Ticket (its acknowledgement could not be sent yet), and the unaddressed message's id.
  readonly completed: string;
  readonly open: string;
  readonly chatter: string;
  // The Receipts of Main's two start lines: the first sent, the second refused once and still pending.
  readonly startSent: string;
  readonly startPending: string;
}

// Runs a real host against a SQLite file with fake extensions and ends with: one Completed Ticket, one open Ticket whose
// start line (Main's own reply, which the messenger refused once) is still a pending Receipt, and one unaddressed message. The host is closed when this returns.
export const START_LINE = "started on it";

export async function populate(path: string, extra: { readonly secondState?: "ready" | "idle" | "blocked"; readonly onEvent?: (event: PivotEvent) => void } = {}): Promise<Populated> {
  const log = eventLog();
  const messenger = createFakeMessenger();
  const executor = createFakeExecutor();
  let starts = 0;
  const main = scripted((last) => {
    // Main says its own start line in each new thread (the core posts nothing at creation); `start:` ids tell it apart.
    // The tool result is followed in the same request by the core's `[ticket … created …]` entry; either names the thread.
    const opened = /^(?:ticket \S+ created; its thread is (\S+);|\[ticket \S+ created from \S+; its thread is (\S+)\])/.exec(last.text);
    if (opened) return call("reply", { threadKey: (opened[1] ?? opened[2])!, text: `${START_LINE} ${(starts += 1)}` });
    const trigger = parseTrigger(last.text);
    if (trigger && last.text.includes(ASK)) return call("create_ticket", { triggerRef: trigger.ref, brief: ASK });
    const report = REPORT.exec(last.text);
    if (report) return call("reply", { threadKey: report[2]!, text: report[3]! });
    // A turn's closing text is never posted by the core.
    return say("");
  });
  const host = await startPivotHost({
    ...fauxModels(main),
    ...(extra.secondState === "ready" && { compaction: { enabled: false, keepRecentTokens: 100 } }),
    openStorage: () => openNodeSqliteStorage(path),
    extensions: [
      { name: "@pivot/test-messenger", facet: definePivotExtensionFacet(messenger, { entryId: messenger.name }) },
      { name: "@pivot/test-executor", facet: definePivotExtensionFacet(executor, { entryId: executor.name }) },
    ],
    executors: { test: { extension: executor.name } },
    defaultExecutor: "test",
    messengers: [messenger.name],
    onEvent(event) {
      log.push(event);
      extra.onEvent?.(event);
    },
  });
  try {
    await messenger.emit({ text: `${ASK} (one)` });
    const opened = await log.waitFor((event) => event.kind === "ticket-opened", "the first Ticket to open");
    if (opened.kind !== "ticket-opened") throw new Error("unreachable");
    const completed = opened.ticketId;
    const start = await log.waitFor((event) => event.kind === "receipt" && event.result === "sent", "Main's start line to be sent");
    if (start.kind !== "receipt") throw new Error("unreachable");

    const running = host.current();
    if (!running) throw new Error("Pivot is not open");
    await running.core.report({ ticketId: completed, state: "ready", text: RESULT, evidence: "checked" });
    await log.waitFor((event) => event.kind === "ticket-finished", "the first Ticket to finish");
    await log.waitFor((event) => event.kind === "receipt" && event.result === "sent" && event.messageId !== start.messageId, "the result to be relayed");

    messenger.failNextSends(1);
    await messenger.emit({ text: `${ASK} (two)` });
    const second = await log.waitFor((event) => event.kind === "ticket-opened" && event.ticketId !== completed, "the second Ticket to open");
    if (second.kind !== "ticket-opened") throw new Error("unreachable");
    const refused = await log.waitFor((event) => event.kind === "receipt" && event.result === "failed", "Main's second start line to fail");
    if (refused.kind !== "receipt") throw new Error("unreachable");

    if (extra.secondState) {
      await running.core.report({ ticketId: second.ticketId, state: extra.secondState, text: RESULT, evidence: "checked", ...(extra.secondState === "blocked" && { question: "Continue?" }) });
    }
    const chatter = await messenger.emit({ text: CHATTER, addressed: false });
    await log.waitFor((event) => event.kind === "disposition" && event.outcome === "filtered", "the unaddressed message to be filtered");
    if (extra.secondState === "ready") {
      await running.core.compact({ requestId: "migration", instructions: "retain across migration" });
      for (let attempt = 0; ; attempt++) {
        const view = await running.core.read({ kind: "compaction", conversation: "main" });
        if (view?.last?.state === "compacted") break;
        if (attempt === 100 || view?.last?.state !== "running") throw new Error(`compaction did not complete: ${view?.last?.state}`);
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    }
    return { log, completed, open: second.ticketId, chatter: chatter.triggerId, startSent: start.messageId, startPending: refused.messageId };
  } finally {
    await host.close();
  }
}
