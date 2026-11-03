import type { JsonObject } from "@earendil-works/pi-durable";
import type { Disposition, ReceiveResult } from "./api.ts";
import type { Trigger } from "@pivot/plugin-sdk";
import { CTX } from "./ctx.ts";
import { type DispositionState, ThreadDoc, TriggerDoc } from "./docs.ts";
import { CoreError } from "./errors.ts";
import { threadDocKeyOf, triggerKeyOf, triggerRefOf } from "./ids.ts";
import type { Runtime } from "./runtime-context.ts";
import { upsertCursor } from "./source-cursors.ts";

const nonEmpty = (value: unknown): value is string => typeof value === "string" && value !== "";

function validate(trigger: Trigger): void {
  const ok =
    typeof trigger === "object" &&
    trigger !== null &&
    nonEmpty(trigger.source?.plugin) &&
    nonEmpty(trigger.source?.instance) &&
    nonEmpty(trigger.triggerId) &&
    Array.isArray(trigger.threadKeys) &&
    trigger.threadKeys.length > 0 &&
    trigger.threadKeys.every(nonEmpty) &&
    nonEmpty(trigger.author?.id) &&
    typeof trigger.text === "string" &&
    typeof trigger.addressed === "boolean" &&
    Number.isFinite(trigger.receivedAt);
  if (!ok) throw new CoreError("invalid_input", "receive: the Trigger is malformed");
}

export function toDisposition(state: DispositionState): Disposition {
  if (state.kind === "filtered") return { kind: "filtered", reason: "unaddressed" };
  if (state.kind === "ticket") return { kind: "ticket", ticketId: state.ticketId };
  return { kind: "main-session", candidates: [...state.candidates], started: [...state.started] };
}

function relayText(trigger: Trigger, candidates: readonly string[]): string {
  const ref = triggerRefOf(trigger.source, trigger.triggerId);
  const [primary, ...others] = trigger.threadKeys;
  const lines = [
    `[trigger ${ref}] from ${trigger.author.name ?? trigger.author.id} in thread ${primary}`,
    `addressed to Pivot: ${trigger.addressed ? "yes" : "no"}`,
  ];
  if (others.length > 0) lines.push(`also in threads: ${others.join(", ")}`);
  if (candidates.length > 0) lines.push(`tickets subscribed to these threads: ${candidates.join(", ")}`);
  lines.push("", trigger.text);
  return lines.join("\n");
}

export function receive(rt: Runtime, trigger: Trigger): Promise<ReceiveResult> {
  validate(trigger);
  return rt.telemetry.startSpan(
    { name: "pivot.receive", attributes: { plugin: trigger.source.plugin, instance: trigger.source.instance } },
    async (span) => {
      const key = triggerKeyOf(trigger.source, trigger.triggerId);
      await rt.failpoint("receive.before-commit");
      const result = await rt.harness.commit(async (tx): Promise<ReceiveResult> => {
        const doc = await tx.doc(TriggerDoc, key, null);
        if (doc.received) {
          const stored = doc.disposition ?? { kind: "filtered" as const };
          return { result: "duplicate", disposition: toDisposition(stored as DispositionState) };
        }

        return rt.telemetry.startSpan({ name: "pivot.route", attributes: { addressed: trigger.addressed } }, async (route) => {
          const subscribed: string[][] = [];
          for (const [position, threadKey] of trigger.threadKeys.entries()) {
            const thread = await tx.doc(ThreadDoc, threadDocKeyOf(threadKey), null);
            subscribed[position] = thread.subscriptions.map((subscription) => subscription.ticketId);
            if (thread.threadKey === "") {
              thread.threadKey = threadKey;
              thread.plugin = trigger.source.plugin;
            }
            thread.lastTriggerId = trigger.triggerId;
            await upsertCursor(tx, trigger.source, threadKey, trigger.triggerId, rt.now());
          }

          doc.received = true;
          doc.source = { plugin: trigger.source.plugin, instance: trigger.source.instance };
          doc.triggerId = trigger.triggerId;
          doc.threadKeys = [...trigger.threadKeys];
          doc.author = { id: trigger.author.id, name: trigger.author.name ?? null };
          doc.text = trigger.text;
          doc.receivedAt = trigger.receivedAt;
          doc.addressed = trigger.addressed;
          doc.raw = JSON.parse(JSON.stringify(trigger.raw)) as JsonObject;

          const candidates = [...new Set(subscribed.flat())];
          const primaryHasSubscriptions = (subscribed[0] ?? []).length > 0;
          if (!trigger.addressed && !primaryHasSubscriptions) {
            doc.disposition = { kind: "filtered" };
            route.setAttributes({ disposition: "filtered" });
            return { result: "accepted", disposition: { kind: "filtered", reason: "unaddressed" } };
          }

          doc.disposition = { kind: "main-session", candidates, started: [] };
          route.setAttributes({ disposition: "main-session", candidates: candidates.length });
          await rt.root.submit(tx, {
            type: "input",
            content: relayText(trigger, candidates),
            requestId: `relay:${key}`,
            whenBusy: "followUp",
            entry: {
              kind: "pivot.trigger",
              data: {
                triggerRef: triggerRefOf(trigger.source, trigger.triggerId),
                threadKey: trigger.threadKeys[0],
                text: trigger.text,
              },
            },
          });
          return { result: "accepted", disposition: { kind: "main-session", candidates, started: [] } };
        });
      }, CTX);
      span.setAttributes({ result: result.result, disposition: result.disposition.kind });
      if (result.result === "accepted") await rt.failpoint("receive.after-commit");
      return result;
    },
  );
}
