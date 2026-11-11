import type { Trigger, ThreadKey } from "@pivot/extension-api";
import { threadKey as makeThreadKey } from "@pivot/extension-api";
import type { Tx } from "@earendil-works/pi-durable";
import type { CreateTicketInput, CreateTicketResult } from "./api.ts";
import { CTX } from "./ctx.ts";
import {
  OutboxDoc,
  ReceiptDoc,
  SourceDoc,
  ThreadDoc,
  TicketStateDoc,
  TicketThreadsDoc,
  TriggerDoc,
  type TriggerState,
} from "./docs.ts";
import { CoreError } from "./errors.ts";
import { ackMessageId, sourceKeyOf, threadDocKeyOf, ticketIdOf, triggerKeyOf, triggerRefOf } from "./ids.ts";
import { ackText, titleOf } from "./messages.ts";
import { displayIdOf, slugOf } from "./slug.ts";
import { deliverReceipt } from "./outbox.ts";
import type { Runtime } from "./runtime-context.ts";
import { findTicketIn, inputOf } from "./ticket-lookup.ts";
import type { TicketInput } from "./ticket-types.ts";

export function triggerFromState(state: Readonly<TriggerState>): Trigger {
  const keys = state.threadKeys.map((key) => makeThreadKey(key));
  return {
    source: { extension: state.source.extension, instance: state.source.instance },
    triggerId: state.triggerId,
    threadKeys: keys as [ThreadKey, ...ThreadKey[]],
    author: state.author.name === null ? { id: state.author.id } : { id: state.author.id, name: state.author.name },
    text: state.text,
    addressed: state.addressed,
    receivedAt: state.receivedAt,
    raw: state.raw,
  };
}

type Created = { readonly created: boolean; readonly startThread: string };

// One commit: the duplicate check comes first (a table read), then the note (an admission), then the task. A throw
// anywhere rolls all of it back together.
// `announced`: the source has a messenger, so the start notice is a Receipt the outbox sends. Without one, the notice is
// the core's own entry in the Main conversation (the same `pivot.ticket-created` write that records the Ticket), and no
// Receipt exists: nothing could ever send it. pi-durable 1.5.0 needs no new mechanism for this.
async function createTicketIn(tx: Tx, rt: Runtime, ticket: TicketInput, title: string, announced: boolean): Promise<Created> {
  const existing = await findTicketIn(tx, ticket.ticketId);
  if (existing) return { created: false, startThread: inputOf(existing).startThread };

  const key = triggerKeyOf(ticket.source, ticket.triggerId);
  const trigger = await tx.doc(TriggerDoc, key, null);
  if (!trigger.received) throw new CoreError("unknown_trigger", `createTicket: the Trigger ${key} was never received`);

  await rt.root.submit(tx, {
    type: "write",
    requestId: `ticket:${ticket.ticketId}`,
    entry: {
      kind: "pivot.ticket-created",
      data: { ticketId: ticket.ticketId, startThread: ticket.startThread, title },
      model: [
        {
          role: "user",
          content: `[ticket ${displayIdOf(ticket.ticketId, ticket.slug)} created from ${triggerRefOf(ticket.source, ticket.triggerId)}; its thread is ${ticket.startThread}] ${title}${announced ? "" : `\n${ackText(displayIdOf(ticket.ticketId, ticket.slug), title)} (recorded here only: this source has no messenger)`}`,
          timestamp: rt.now(),
        },
      ],
    },
  });

  const taskId = await tx.createTask(rt.ticketTask, ticket, {
    ownership: { kind: "conversation" },
    conversationId: rt.root.id,
    background: true,
  });
  await tx.doc(TicketStateDoc, taskId);

  const thread = await tx.doc(ThreadDoc, threadDocKeyOf(ticket.startThread), null);
  if (thread.threadKey === "") {
    thread.threadKey = ticket.startThread;
    thread.extension = trigger.source.extension;
  }
  thread.subscriptions.push({ ticketId: ticket.ticketId, kind: "start", at: rt.now() });
  (await tx.doc(TicketThreadsDoc, ticket.ticketId, null)).threads.push({ threadKey: ticket.startThread, kind: "start", at: rt.now() });

  const cursors = await tx.doc(SourceDoc, sourceKeyOf(ticket.source), null);
  if (cursors.extension === "") {
    cursors.extension = ticket.source.extension;
    cursors.instance = ticket.source.instance;
  }
  cursors.threads ??= {};
  if (cursors.threads[ticket.startThread] === undefined) cursors.threads[ticket.startThread] = { after: "", at: rt.now() };

  const disposition = trigger.disposition;
  if (disposition !== null && disposition.kind === "main-session") disposition.started.push(ticket.ticketId);

  if (announced) {
    const receipt = await tx.doc(ReceiptDoc, ackMessageId(ticket.ticketId), null);
    receipt.threadKey = ticket.startThread;
    receipt.text = ackText(displayIdOf(ticket.ticketId, ticket.slug), title);
    receipt.status = "pending";
    receipt.attempts = 0;
    receipt.updatedAt = rt.now();
    receipt.createdAt = rt.now();
    (await tx.doc(OutboxDoc)).pending.push(ackMessageId(ticket.ticketId));
  }
  return { created: true, startThread: ticket.startThread };
}

export async function createTicket(rt: Runtime, input: CreateTicketInput): Promise<CreateTicketResult> {
  const index = input?.index ?? 0;
  if (
    typeof input?.source?.extension !== "string" ||
    input.source.extension === "" ||
    typeof input.source.instance !== "string" ||
    input.source.instance === "" ||
    typeof input.triggerId !== "string" ||
    input.triggerId === "" ||
    !Number.isInteger(index) ||
    index < 0 ||
    typeof input.brief !== "string" ||
    input.brief.trim() === "" ||
    (input.title !== undefined && typeof input.title !== "string")
  ) {
    throw new CoreError("invalid_input", "createTicket: source, triggerId, a non-empty brief and a non-negative index are required");
  }
  const ticketId = ticketIdOf(input.source, input.triggerId, index);
  const messenger = rt.messenger(input.source.extension);

  return rt.lock(ticketId, async () => {
    const existing = await rt.harness.commit(async (tx) => {
      const record = await findTicketIn(tx, ticketId);
      return record ? inputOf(record).startThread : undefined;
    }, CTX);
    if (existing !== undefined) {
      if (messenger) await deliverReceipt(rt, ackMessageId(ticketId));
      return { ticketId, created: false, startThread: makeThreadKey(existing) };
    }

    // Checked only for a Ticket that is created now: a repeat of an earlier call must still answer "already existed".
    const executor = rt.executors.choose(input.executor, "createTicket");
    const stored = await rt.harness.snapshot(TriggerDoc, triggerKeyOf(input.source, input.triggerId), CTX);
    if (!stored || !stored.received) {
      throw new CoreError("unknown_trigger", "createTicket: the Trigger was never received; deliver it through receive first");
    }
    // Fan-out's own hand-over never reaches this path (it drives the existing Ticket through `deliver`), so a Disposition
    // of kind "ticket" here always means Main is trying to take owned work as a new Ticket; it must only be able to stop it.
    if (stored.disposition !== null && stored.disposition.kind === "ticket") {
      throw new CoreError("trigger_owned", `createTicket: ticket ${stored.disposition.ticketId} already holds this Trigger (fan-out); only stop_ticket can act on it`);
    }
    const trigger = triggerFromState(stored);
    const title = input.title?.trim() || titleOf(input.brief);
    // Worked out once, here, from the title this Ticket is created with (an explicit `title` included, which nothing else
    // stores), and carried by every later period through `...previous` in deliver and retry.
    const slug = slugOf(title);

    // A source without a messenger cannot open a thread: the core makes the Ticket's thread key itself.
    let startThread: string = messenger ? trigger.threadKeys[0] : `${trigger.source.extension}:t-${ticketId}`;
    if (messenger?.openThread) {
      try {
        startThread = await messenger.openThread(trigger, title);
      } catch (error) {
        throw new CoreError("unavailable", `createTicket: the messenger could not open a thread: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
      }
    }

    await rt.failpoint("create.after-open-thread");

    const created = await rt.harness.commit(
      (tx) =>
        createTicketIn(
          tx,
          rt,
          {
            ticketId,
            source: { extension: input.source.extension, instance: input.source.instance },
            triggerId: input.triggerId,
            index,
            startThread,
            brief: input.brief,
            slug,
            executor,
            prev: null,
            lane: null,
            base: 0,
            resume: null,
          },
          title,
          messenger !== undefined,
        ),
      CTX,
    );
    if (created.created) {
      const source = { extension: input.source.extension, instance: input.source.instance };
      rt.emit({ kind: "disposition", source, triggerId: input.triggerId, outcome: "started", ticketIds: [ticketId] });
      rt.emit({ kind: "ticket-opened", ticketId, startThread: makeThreadKey(created.startThread) });
      await rt.failpoint("create.after-commit");
    }
    if (messenger) await deliverReceipt(rt, ackMessageId(ticketId));
    return { ticketId, created: created.created, startThread: makeThreadKey(created.startThread) };
  });
}
