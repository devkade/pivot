import { readFileSync } from "node:fs";
import { DEFAULT_TIME_ZONE, entryId, formatTime, threadKey, type Trigger } from "@pivot/extension-api";
import type { Finding } from "./detect.ts";

// The sentence that tells Main what to do with a notice lives in ../prompts/ so it can be tuned as prose; it is the
// extension's own asset, read once at load. One trailing newline is the file's, not the text's.
const NOTICE_ACTION = readFileSync(new URL("../prompts/notice-action.md", import.meta.url), "utf8").replace(/\n$/, "");

// `timeZone` renders `since:` on the deployment's wall clock; absent or UTC, the same ISO 8601 UTC text as before.
export function noticeText(finding: Finding, now: number, timeZone: string = DEFAULT_TIME_ZONE): string {
  const lines = ["WATCHDOG NOTICE (machine-generated; no person wrote this)", `kind: ${finding.kind}`];
  // `<slug>-<ticketId>` when the finding came from a Ticket view; the bare id otherwise.
  if (finding.ticketId !== undefined) lines.push(`ticket: ${finding.displayId ?? finding.ticketId}`);
  lines.push(`since: ${formatTime(finding.base, timeZone)}`);
  lines.push(`silent_for_minutes: ${Math.floor((now - finding.base) / 60_000)}`);
  const f = finding.fields;
  if (finding.kind === "stalled-ticket" && f.lastReportState !== undefined) {
    lines.push(`last_report: ${f.lastReportState}: ${f.lastReportText}`);
  }
  if (finding.kind === "connection") lines.push(`entry: ${f.entry} ${f.status} ${f.detail}`.trimEnd());
  // The Ticket itself may be working fine: what is missing is any word to the person, so the notice says where it is missing.
  if (finding.kind === "ticket-silent") lines.push(`thread: ${f.thread} ${f.silent}`);
  lines.push(NOTICE_ACTION);
  return lines.join("\n");
}

export function triggerOf(finding: Finding, options: { readonly entry: string; readonly now: number; readonly timeZone?: string }): Trigger {
  if (finding.threadKey === undefined) throw new TypeError(`finding ${finding.id} has no thread`);
  return {
    source: { entry: entryId(options.entry) },
    triggerId: finding.id,
    threadKeys: [threadKey(finding.threadKey)],
    author: { id: "watchdog", name: "Watchdog" },
    text: noticeText(finding, options.now, options.timeZone ?? DEFAULT_TIME_ZONE),
    addressed: true,
    receivedAt: options.now,
    raw: { kind: finding.kind, ...finding.fields },
  };
}
