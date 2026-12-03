import { defineTask } from "@earendil-works/pi-durable";
import { OutboxDoc, ReceiptDoc, ThreadDoc, TicketThreadsDoc, TriggerDoc } from "./docs.ts";
import { openingMessageId, threadDocKeyOf, triggerKeyOf } from "./ids.ts";
import { deliverReceipt, openingBoundary, threadSendLock } from "./outbox.ts";
import type { OpeningInput, OpeningTask, Runtime } from "./runtime-context.ts";
import { triggerFromState } from "./trigger-state.ts";

export function createOpeningTask(runtimeOf: () => Runtime): OpeningTask {
  return defineTask<OpeningInput, { phase: "open" }, null>({
    name: "pivot.thread-opening",
    version: 1,
    initial: () => ({ phase: "open" }),
    phases: {
      open: async (task, rt, context) => {
        const runtime = runtimeOf();
        const input = task.input;
        const target = threadDocKeyOf(input.threadKey);
        const source = await rt.snapshot(TriggerDoc, triggerKeyOf(input.source, input.triggerId), context);
        const origin = source?.threadKeys[0];
        if (!source || origin === undefined) throw new Error("Missing start Trigger for thread opening");
        const channel = runtime.channel(input.entry);
        const failureId = await runtime.lock(threadSendLock(input.threadKey), async () => {
          const thread = await rt.snapshot(ThreadDoc, target, context);
          let failure: string | undefined;
          if (input.open && thread?.opening !== "ready") {
            try {
              const open = channel?.openThread?.bind(channel);
              if (!open) throw new Error("The channel cannot open the planned thread");
              const actual = await runtime.telemetry.startSpan({ name: "pivot.create.thread-open" }, () => open(triggerFromState(source), input.title));
              if (actual !== input.threadKey) throw new Error("The channel opened a different thread than planned");
            } catch (error) {
              runtime.reportExtension(error);
              failure = error instanceof Error ? error.message : String(error);
            }
            if (failure === undefined) await runtime.failpoint("create.after-open-thread");
          }
          if (rt.signal.aborted) return undefined;
          const boundary = failure === undefined
            ? await runtime.telemetry.startSpan({ name: "pivot.create.history" }, () => openingBoundary(runtime, channel, input.threadKey))
            : undefined;
          const messageId = `open-failure:${input.ticketId}`;
          await rt.commit(async (tx) => {
            if (input.open) (await tx.doc(ThreadDoc, target, null)).opening = failure === undefined ? "ready" : "failed";
            const held = await tx.doc(ReceiptDoc, openingMessageId(input.ticketId), null);
            if (failure === undefined) {
              if (boundary !== undefined) {
                held.openingAfter = boundary;
                (await tx.doc(TicketThreadsDoc, input.ticketId, null)).openingAfter = boundary;
              }
              return { status: "terminal", outcome: { status: "completed", result: null } };
            }
            held.status = "gone";
            const outbox = await tx.doc(OutboxDoc);
            outbox.opening = (outbox.opening ?? []).filter((id) => id !== openingMessageId(input.ticketId));
            const receipt = await tx.doc(ReceiptDoc, messageId, null);
            receipt.threadKey = origin;
            receipt.text = `Could not open the thread for ${input.title}. The work did not start: ${failure}`;
            receipt.createdAt = receipt.updatedAt = runtime.now();
            outbox.pending.push(messageId);
            return { status: "terminal", outcome: { status: "failed", error: { message: failure } } };
          }, context);
          return failure === undefined ? undefined : messageId;
        });
        if (failureId !== undefined) await deliverReceipt(runtime, failureId);
      },
    },
    abort: (_task, rt, context) => rt.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
  });
}
