import { threadKey as makeThreadKey } from "@pivot/extension-api";
import type { Tx } from "@earendil-works/pi-durable";
import type { CreateTicketInput, CreateTicketResult, Plan } from "./api.ts";
import { CTX } from "./ctx.ts";
import {
  OutboxDoc,
  ReceiptDoc,
  SourceDoc,
  ThreadDoc,
  TicketIndexDoc,
  TicketRecordDoc,
  TicketThreadsDoc,
  TriggerDoc,
} from "./docs.ts";
import type { ChannelAPI } from "@pivot/extension-api";
import { CoreError } from "./errors.ts";
import { openingMessageId, sourceKeyOf, threadDocKeyOf, ticketIdOf, triggerKeyOf, triggerRefOf } from "./ids.ts";
import { openingText, titleOf } from "./messages.ts";
import { openingBoundary, threadSendLock } from "./outbox.ts";
import { validatePlan } from "./plan.ts";
import { createFirstPeriod } from "./period.ts";
import { displayIdOf, slugFor } from "./slug.ts";
import type { Runtime } from "./runtime-context.ts";
import { findTicketIn, inputOf } from "./ticket-lookup.ts";
import type { TicketInput } from "./ticket-types.ts";
import { triggerFromState } from "./trigger-state.ts";
import type { TicketWorkspace } from "./options.ts";

async function resolveWorkspace(rt: Runtime, asked: NonNullable<CreateTicketInput["workspace"]>, defaultBranch: string): Promise<TicketWorkspace> {
  const workspaces = rt.options.workspaces;
  if (workspaces === undefined) throw new CoreError("invalid_input", "createTicket: this Pivot has no workspaces; create the ticket without one");
  try {
    return await workspaces.resolve({ ...asked, defaultBranch });
  } catch (error) {
    throw new CoreError("invalid_input", `createTicket: workspace: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}


type Created = { readonly created: boolean; readonly startThread: string; readonly opening?: "pending" | "failed" };

// One commit: the duplicate check comes first (a table read), then the note (an admission), then the task. A throw
// anywhere rolls all of it back together.
// Creating a Ticket posts nothing and promises nothing. The `pivot.ticket-created` entry is Main's own record of what it
// just did (the create_ticket tool result carries the same facts into the same turn, which is what Main answers from), and
// the only message a Ticket's Thread may get on the core's behalf is the held opening line `hasChannel` controls: with no
// messenger nothing could ever send one, so none is written (pi-durable 1.5.0 needs no new mechanism for this).
async function createTicketIn(tx: Tx, rt: Runtime, ticket: TicketInput, title: string, hasChannel: boolean, answerEntry: string | undefined, openingAfter: string | null | undefined, threadPlan?: { readonly open: boolean }, plan?: Plan): Promise<Created> {
  const existing = await findTicketIn(tx, ticket.ticketId);
  if (existing) return { created: false, startThread: inputOf(existing).startThread };

  const key = triggerKeyOf(ticket.source, ticket.triggerId);
  const trigger = await tx.doc(TriggerDoc, key, null);
  if (!trigger.received) throw new CoreError("unknown_trigger", `createTicket: the Trigger ${key} was never received`);

  await rt.root.admit(tx, {
    type: "write",
    requestId: `ticket:${ticket.ticketId}`,
    entry: {
      kind: "pivot.ticket-created",
      data: { ticketId: ticket.ticketId, startThread: ticket.startThread, title, triggerRef: triggerRefOf(ticket.source, ticket.triggerId), hasChannel },
      model: [
        {
          role: "user",
          content: `[ticket ${displayIdOf(ticket.ticketId, ticket.slug)} created from ${triggerRefOf(ticket.source, ticket.triggerId)}; its thread is ${ticket.startThread}] ${title}${threadPlan?.open ? " (Thread opening may still be pending.)" : ""}`,
          timestamp: rt.now(),
        },
      ],
    },
  });

  const thread = await tx.doc(ThreadDoc, threadDocKeyOf(ticket.startThread), null);
  if (threadPlan !== undefined && answerEntry !== undefined) {
    ticket.openingTask = await tx.createTask(rt.openingTask, {
      ticketId: ticket.ticketId, source: ticket.source, triggerId: ticket.triggerId, threadKey: ticket.startThread,
      entry: answerEntry, title, open: threadPlan.open,
    }, { ownership: { kind: "conversation" }, conversationId: rt.root.id, background: true });
    if (threadPlan.open && thread.opening !== "ready") thread.opening = "pending";
  }
  if (plan !== undefined && plan.state === "pending") {
    // The Ticket waits for a person: the record exists (so the list shows it in approval), the start facts are kept here
    // because no task exists yet, and no period starts until the plan is approved.
    const record = await tx.doc(TicketRecordDoc, ticket.ticketId, null);
    record.ticketId = ticket.ticketId;
    record.latestTaskId = 0;
    record.generations = 0;
    record.lane = ticket.lane;
    record.reportSeq = 0;
    record.plan = plan;
    record.pendingStart = {
      ticketId: ticket.ticketId,
      source: ticket.source,
      triggerId: ticket.triggerId,
      index: ticket.index,
      startThread: ticket.startThread,
      brief: ticket.brief,
      ...(ticket.openingTask === undefined ? {} : { openingTask: ticket.openingTask }),
      ...(ticket.slug === undefined ? {} : { slug: ticket.slug }),
      ...(ticket.executor === undefined ? {} : { executor: ticket.executor }),
      ...(ticket.workspace === undefined ? {} : { workspace: ticket.workspace }),
    };
    const index = await tx.doc(TicketIndexDoc);
    if (!index.ticketIds.includes(ticket.ticketId)) index.ticketIds = [...index.ticketIds, ticket.ticketId];
  } else {
    await createFirstPeriod(rt, tx, ticket);
    if (plan !== undefined) (await tx.doc(TicketRecordDoc, ticket.ticketId, null)).plan = plan;
  }

  if (thread.threadKey === "") {
    thread.threadKey = ticket.startThread;
    thread.entry = trigger.source.entry;
    // Who took this Thread (the Trigger's own entry) and who may answer in it (issue 05) are recorded apart: only
    // written when they actually differ, so a Thread answered by its own entry stores nothing extra.
    if (answerEntry !== undefined && answerEntry !== trigger.source.entry) thread.channel = answerEntry as typeof thread.entry;
  }
  const openedAt = rt.now();
  thread.subscriptions.push({ ticketId: ticket.ticketId, kind: "start", at: openedAt });
  const ticketThreads = await tx.doc(TicketThreadsDoc, ticket.ticketId, null);
  ticketThreads.threads.push({ threadKey: ticket.startThread, kind: "start", at: openedAt });
  if (hasChannel) {
    ticketThreads.openingAt = openedAt;
    if (openingAfter !== undefined) ticketThreads.openingAfter = openingAfter;
  }

  const cursors = await tx.doc(SourceDoc, sourceKeyOf(ticket.source), null);
  if (cursors.entry === "") {
    cursors.entry = ticket.source.entry;
  }
  cursors.threads ??= {};
  if (cursors.threads[ticket.startThread] === undefined) cursors.threads[ticket.startThread] = { after: "", at: rt.now() };

  const disposition = trigger.disposition;
  if (disposition !== null && disposition.kind === "main-session") disposition.started.push(ticket.ticketId);

  if (hasChannel) await holdOpening(tx, ticket, title, openedAt, openingAfter);
  return { created: true, startThread: ticket.startThread, ...(thread.opening === "pending" ? { opening: "pending" } : {}) };
}

// The held opening line (outbox.ts `sweepOpenings`): written now, sent only if the Thread is still silent after the delay.
async function holdOpening(tx: Tx, ticket: TicketInput, title: string, now: number, openingAfter: string | null | undefined): Promise<void> {
  const messageId = openingMessageId(ticket.ticketId);
  const receipt = await tx.doc(ReceiptDoc, messageId, null);
  receipt.threadKey = ticket.startThread;
  receipt.text = openingText(displayIdOf(ticket.ticketId, ticket.slug), title);
  receipt.status = "pending";
  receipt.attempts = 0;
  receipt.updatedAt = now;
  receipt.createdAt = now;
  if (openingAfter !== undefined) receipt.openingAfter = openingAfter;
  const outbox = await tx.doc(OutboxDoc);
  outbox.opening = [...(outbox.opening ?? []).filter((id) => id !== messageId), messageId];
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
    (input.slug !== undefined && typeof input.slug !== "string")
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
      if (!record) return undefined;
      const startThread = inputOf(record).startThread;
      const { opening } = await tx.doc(ThreadDoc, threadDocKeyOf(startThread), null);
      return { startThread, ...(opening === "pending" || opening === "failed" ? { opening } : {}) };
    }, CTX);
    if (existing !== undefined) {
      // A repeat names the Thread and posts nothing: the Ticket's opening was decided when it was created, and posting it
      // again here would be the very message this change removed.
      return { ticketId, created: false, ...existing, startThread: makeThreadKey(existing.startThread) };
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
    // Checked before a thread opens, so a workspace or a plan Main got wrong costs nothing and Main can ask the person.
    const workspace = input.workspace === undefined ? undefined : await resolveWorkspace(rt, input.workspace, `pivot/${displayIdOf(ticketId, slug)}`);
    const approval = rt.options.planApproval ?? "on";
    const draft = input.plan === undefined ? undefined : validatePlan(input.plan);
    const plan: Plan | undefined = draft === undefined ? undefined : { ...draft, rev: 1, state: approval === "off" ? "approved" : "pending", ...(approval === "off" ? { approvedAt: rt.now() } : {}) };

    // Neither the source nor a home channel can answer: the core makes the Ticket's thread key itself.
    const threadPlan = channel?.planThread?.(trigger);
    let startThread: string = threadPlan?.threadKey ?? (channel ? trigger.threadKeys[0] : `${trigger.source.entry}:t-${ticketId}`);
    if (threadPlan === undefined && channel?.openThread) {
      try {
        startThread = await channel.openThread(trigger, title);
      } catch (error) {
        throw new CoreError("unavailable", `createTicket: the messenger could not open a thread: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
      }
    }

    if (threadPlan === undefined) await rt.failpoint("create.after-open-thread");

    const persist = (openingAfter: string | null | undefined) => rt.telemetry.startSpan({ name: "pivot.create.commit" }, () =>
      rt.harness.commit(
        (tx) => createTicketIn(tx, rt, {
          ticketId,
          source: { entry: input.source.entry },
          triggerId: input.triggerId,
          index,
          startThread,
          brief: input.brief,
          slug,
          executor,
          ...(workspace === undefined ? {} : { workspace }),
          prev: null,
          lane: null,
          base: 0,
          resume: null,
        }, title, channel !== undefined, answerEntry, openingAfter, threadPlan, plan),
        CTX,
      ));
    const created = threadPlan !== undefined ? await persist(undefined) : await rt.lock(threadSendLock(startThread), async () =>
      persist(await openingBoundary(rt, channel, startThread)));
    if (created.created) {
      const source = { entry: input.source.entry };
      rt.emit({ kind: "disposition", source, triggerId: input.triggerId, outcome: "started", ticketIds: [ticketId] });
      rt.emit({ kind: "ticket-opened", ticketId, startThread: makeThreadKey(created.startThread) });
      await rt.failpoint("create.after-commit");
    }
    return { ticketId, ...created, startThread: makeThreadKey(created.startThread) };
  });
}
