import { threadKey, type Trigger } from "@pivot/plugin-sdk";
import type { Finding } from "./detect.ts";

export const WATCHDOG_SOURCE_PLUGIN = "watchdog";

export function noticeText(finding: Finding, now: number): string {
  const lines = ["WATCHDOG NOTICE (machine-generated; no person wrote this)", `kind: ${finding.kind}`];
  if (finding.ticketId !== undefined) lines.push(`ticket: ${finding.ticketId}`);
  lines.push(`since: ${new Date(finding.base).toISOString()}`);
  lines.push(`silent_for_minutes: ${Math.floor((now - finding.base) / 60_000)}`);
  const f = finding.fields;
  if (finding.kind === "stalled-ticket" && f.lastReportState !== undefined) {
    lines.push(`last_report: ${f.lastReportState}: ${f.lastReportText}`);
  }
  if (finding.kind === "connection") lines.push(`entry: ${f.entry} ${f.status} ${f.detail}`.trimEnd());
  if (finding.kind === "receipt-pending") lines.push(`message: ${finding.messageId}`);
  lines.push(
    "Tell the person in this thread, in one or two sentences, what is stuck and for how long. Do not call create_ticket or deliver for this notice, do not guess a cause, and do not promise a fix.",
  );
  return lines.join("\n");
}

export function triggerOf(finding: Finding, options: { readonly instance: string; readonly now: number }): Trigger {
  if (finding.threadKey === undefined) throw new TypeError(`finding ${finding.id} has no thread`);
  return {
    source: { plugin: WATCHDOG_SOURCE_PLUGIN, instance: options.instance },
    triggerId: finding.id,
    threadKeys: [threadKey(finding.threadKey)],
    author: { id: "watchdog", name: "Watchdog" },
    text: noticeText(finding, options.now),
    addressed: true,
    receivedAt: options.now,
    raw: { kind: finding.kind, ...finding.fields },
  };
}
