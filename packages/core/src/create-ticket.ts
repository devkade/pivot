import type { ReplyTarget, Trigger, ThreadKey } from "@pivot/extension-api";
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
  type ReplyState,
  type TriggerState,
} from "./docs.ts";
import type { ChannelAPI } from "@pivot/extension-api";
import { CoreError } from "./errors.ts";
import { ackMessageId, sourceKeyOf, threadDocKeyOf, ticketIdOf, triggerKeyOf, triggerRefOf } from "./ids.ts";
import { ackText, titleOf } from "./messages.ts";
import { displayIdOf, slugFor } from "./slug.ts";
import { deliverReceipt } from "./outbox.ts";
import { readPrompt } from "./prompt-files.ts";
import type { Runtime } from "./runtime-context.ts";
import { findTicketIn, inputOf } from "./ticket-lookup.ts";
import type { TicketInput } from "./ticket-types.ts";

const START_NOTICE_GUIDANCE = readPrompt("ticket-start-notice.md");

function replyOf(state: ReplyState): ReplyTarget {
  return {
    messageId: state.messageId,
    ...(state.author === null ? {} : { author: state.author.name === null ? { id: state.author.id } : { id: state.author.id, name: state.author.name } }),
    ...(state.text === null ? {} : { text: state.text }),
    ...(state.fromPivot ? { fromPivot: true } : {}),
  };
}

export function triggerFromState(state: Readonly<TriggerState>): Trigger {
  const keys = state.threadKeys.map((key) => makeThreadKey(key));
  return {
    source: { entry: state.source.entry },
    triggerId: state.triggerId,
    threadKeys: keys as [ThreadKey, ...ThreadKey[]],
    author: state.author.name === null ? { id: state.author.id } : { id: state.author.id, name: state.author.name },
    text: state.text,
    addressed: state.addressed,
    receivedAt: state.receivedAt,
    ...(state.replyTo === undefined ? {} : { replyTo: replyOf(state.replyTo) }),
    raw: state.raw,
  };
}

type Created = { readonly created: boolean; readonly startThread: string };

// One commit: the duplicate check comes first (a table read), then the note (an admission), then the task. A throw
// anywhere rolls all of it back together.
// `announced`: the source has a messenger, so the start notice is a Receipt the outbox sends. Without one, the notice is
// the core's own entry in the Main conversation (the same `pivot.ticket-created` write that records the Ticket), and no
// Receipt exists: nothing could ever send it. pi-durable 1.5.0 needs no new mechanism for this.
async function createTicketIn(tx: Tx, rt: Runtime, ticket: TicketInput, title: string, announced: boolean, answerEntry: string | undefined): Promise<Created> {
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
          content: `[ticket ${displayIdOf(ticket.ticketId, ticket.slug)} created from ${triggerRefOf(ticket.source, ticket.triggerId)}; its thread is ${ticket.startThread}] ${title}\n${announced ? START_NOTICE_GUIDANCE : `${ackText(displayIdOf(ticket.ticketId, ticket.slug), title)} (recorded here only: this source has no messenger)`}`,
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
    thread.entry = trigger.source.entry;
    // Who took this Thread (the Trigger's own entry) and who may answer in it (issue 05) are recorded apart: only
    // written when they actually differ, so a Thread answered by its own entry stores nothing extra.
    if (answerEntry !== undefined && answerEntry !== trigger.source.entry) thread.channel = answerEntry as typeof thread.entry;
  }
  thread.subscriptions.push({ ticketId: ticket.ticketId, kind: "start", at: rt.now() });
  (await tx.doc(TicketThreadsDoc, ticket.ticketId, null)).threads.push({ threadKey: ticket.startThread, kind: "start", at: rt.now() });

  const cursors = await tx.doc(SourceDoc, sourceKeyOf(ticket.source), null);
  if (cursors.entry === "") {
    cursors.entry = ticket.source.entry;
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
    typeof input?.source?.entry !== "string" ||
    input.source.entry === "" ||
    typeof input.triggerId !== "string" ||
    input.triggerId === "" ||
    !Number.isInteger(index) ||
    index < 0 ||
    typeof input.brief !== "string" ||
    input.brief.trim() === "" ||
    (input.title !== undefined && typeof input.title !== "string") ||
    (input.slug !== undefined && typeof input.slug !== "string") ||
    (input.assumptions !== undefined && typeof input.assumptions !== "string")
  ) {
    throw new CoreError("invalid_input", "createTicket: source, triggerId, a non-empty brief and a non-negative index are required");
  }
  const ticketId = ticketIdOf(input.source, input.triggerId, index);
  const sourceChannel = rt.channel(input.source.entry);
  // The source itself cannot answer: fall back to the home channel (issue 05), so a Ticket opened from a trigger-only
  // entry (a GitHub webhook) is still answered somewhere, through whichever entry `composed.homeChannel` names.
  const homeEntry = sourceChannel === undefined ? rt.homeChannel() : undefined;
  const answerEntry = sourceChannel !== undefined ? input.source.entry : homeEntry;
  const channel: ChannelAPI | undefined = sourceChannel ?? (homeEntry === undefined ? undefined : rt.channel(homeEntry));

  return rt.lock(ticketId, async () => {
    const existing = await rt.harness.commit(async (tx) => {
      const record = await findTicketIn(tx, ticketId);
      return record ? inputOf(record).startThread : undefined;
    }, CTX);
    if (existing !== undefined) {
      if (channel) await deliverReceipt(rt, ackMessageId(ticketId));
      return { ticketId, created: false, startThread: makeThreadKey(existing) };
    }

    // Checked only for a Ticket that is created now: a repeat of an earlier call must still answer "already existed".
    const executor = rt.executors.choose(input.executor, "createTicket");
    const stored = await rt.harness.snapshot(TriggerDoc, triggerKeyOf(input.source, input.triggerId), CTX);
    if (!stored?.received) {
      throw new CoreError("unknown_trigger", "createTicket: the Trigger was never received; deliver it through receive first");
    }
    // A Disposition of kind "ticket" means the user typed this Trigger straight into that Ticket (`receive`'s `deliverTo`),
    // so Main taking it as a new Ticket would split one message between two; it may only stop the holder.
    if (stored.disposition !== null && stored.disposition.kind === "ticket") {
      throw new CoreError("trigger_owned", `createTicket: ticket ${stored.disposition.ticketId} already holds this Trigger; only stop_ticket can act on it`);
    }
    const trigger = triggerFromState(stored);
    // The title is the messenger's thread name and is written in the person's language; the slug is the readable half of the
    // id and is English, from the English name Main passes when the title is not English. Both are worked out once, here,
    // from what this Ticket is created with (neither is stored anywhere else), and the slug is carried by every later period
    // through `...previous` in deliver and retry.
    const title = input.title?.trim() || titleOf(input.brief);
    const slug = slugFor(title, input.slug);

    // Neither the source nor a home channel can answer: the core makes the Ticket's thread key itself.
    let startThread: string = channel ? trigger.threadKeys[0] : `${trigger.source.entry}:t-${ticketId}`;
    if (channel?.openThread) {
      try {
        startThread = await channel.openThread(trigger, title);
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
            source: { entry: input.source.entry },
            triggerId: input.triggerId,
            index,
            startThread,
            brief: input.brief,
            // allow-comment: copied from the stored Trigger, not from Main, so no brief can rewrite the person's words
            ...(stored.text.trim() === "" ? {} : { request: stored.text }),
            // allow-comment: only a messenger or the host's own user route carries a person; any other entry's text must not outrank the brief
            ...(stored.text.trim() === "" || sourceChannel !== undefined || input.source.entry === rt.options.userEntry ? {} : { requestFrom: input.source.entry }),
            ...(input.assumptions === undefined || input.assumptions.trim() === "" ? {} : { assumptions: input.assumptions }),
            slug,
            executor,
            prev: null,
            lane: null,
            base: 0,
            resume: null,
          },
          title,
          channel !== undefined,
          answerEntry,
        ),
      CTX,
    );
    if (created.created) {
      const source = { entry: input.source.entry };
      rt.emit({ kind: "disposition", source, triggerId: input.triggerId, outcome: "started", ticketIds: [ticketId] });
      rt.emit({ kind: "ticket-opened", ticketId, startThread: makeThreadKey(created.startThread) });
      await rt.failpoint("create.after-commit");
    }
    if (channel) await deliverReceipt(rt, ackMessageId(ticketId));
    return { ticketId, created: created.created, startThread: makeThreadKey(created.startThread) };
  });
}
