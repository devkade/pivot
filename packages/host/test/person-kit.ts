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

export interface EventLog {
  readonly events: PivotEvent[];
  readonly lines: string[];
  push(event: PivotEvent): void;
  waitFor(predicate: (event: PivotEvent) => boolean, what: string): Promise<PivotEvent>;
}

export function eventLog(): EventLog {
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

const REPORT = /^\[report ticket (\S+)\] state: \w+; reply in thread (\S+)\n([^\n]*)/;

export interface Populated {
  readonly log: EventLog;
  // Completed Ticket, open Ticket (its acknowledgement could not be sent yet), and the unaddressed message's id.
  readonly completed: string;
  readonly open: string;
  readonly chatter: string;
}

// Runs a real host against a SQLite file with fake extensions and ends with: one Completed Ticket, one open Ticket whose
// acknowledgement is still a pending Receipt, and one unaddressed message. The host is closed when this returns.
export async function populate(path: string, extra: { readonly onEvent?: (event: PivotEvent) => void } = {}): Promise<Populated> {
  const log = eventLog();
  const messenger = createFakeMessenger();
  const executor = createFakeExecutor();
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger && last.text.includes(ASK)) return call("create_ticket", { triggerRef: trigger.ref, brief: ASK });
    const report = REPORT.exec(last.text);
    if (report) return call("reply", { threadKey: report[2]!, text: report[3]! });
    // A turn that only opened a Ticket ends silent: its closing text would post to the source thread as another
    // Receipt (main-answer.ts), and the fixture waits on "the first non-ack Receipt" as the relayed result.
    return say("");
  });
  const host = await startPivotHost({
    ...fauxModels(main),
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
    await log.waitFor((event) => event.kind === "receipt" && event.result === "sent", "the acknowledgement to be sent");

    const running = host.current();
    if (!running) throw new Error("Pivot is not open");
    await running.core.report({ ticketId: completed, state: "ready", text: RESULT, evidence: "checked" });
    await log.waitFor((event) => event.kind === "ticket-finished", "the first Ticket to finish");
    await log.waitFor((event) => event.kind === "receipt" && event.result === "sent" && !event.messageId.startsWith("ack:"), "the result to be relayed");

    messenger.failNextSends(1);
    await messenger.emit({ text: `${ASK} (two)` });
    const second = await log.waitFor((event) => event.kind === "ticket-opened" && event.ticketId !== completed, "the second Ticket to open");
    if (second.kind !== "ticket-opened") throw new Error("unreachable");
    await log.waitFor((event) => event.kind === "receipt" && event.result === "failed", "the acknowledgement to fail");

    const chatter = await messenger.emit({ text: CHATTER, addressed: false });
    await log.waitFor((event) => event.kind === "disposition" && event.outcome === "filtered", "the unaddressed message to be filtered");
    return { log, completed, open: second.ticketId, chatter: chatter.triggerId };
  } finally {
    await host.close();
  }
}
