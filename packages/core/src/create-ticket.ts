import { threadKey as makeThreadKey } from "@pivot/extension-api";
import type { Tx } from "@earendil-works/pi-durable";
import type { CreateTicketInput, CreateTicketResult } from "./api.ts";
import { CTX } from "./ctx.ts";
import {
  OutboxDoc,
  ReceiptDoc,
  SourceDoc,
  ThreadDoc,
  TicketThreadsDoc,
  TriggerDoc,
} from "./docs.ts";
import type { ChannelAPI } from "@pivot/extension-api";
import { isThinkingLevel, THINKING_LEVELS } from "./agent-settings.ts";
import { CoreError } from "./errors.ts";
import { DONE_WHEN_MAX_CHARS } from "./done-check.ts";
import { openingMessageId, sourceKeyOf, threadDocKeyOf, ticketIdOf, triggerKeyOf, triggerRefOf } from "./ids.ts";
import { languageOf } from "./language.ts";
import { openingText } from "./messages.ts";
import { numberIn, shortTitle, shownIn } from "./ticket-names.ts";
import { openingBoundary, threadSendLock } from "./outbox.ts";
import { createFirstPeriod } from "./period.ts";
import { displayIdOf, slugFor } from "./slug.ts";import type { Runtime } from "./runtime-context.ts";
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


// A done-when check is one command on one line: a newline would make the second line a command nobody wrote on purpose in
// the Ticket's own directory, and an empty one would refuse every ready Report with nothing to run.
function checkedDoneWhen(doneWhen: CreateTicketInput["doneWhen"]): string | undefined {
  if (doneWhen === undefined) return undefined;
  if (typeof doneWhen !== "string") throw new CoreError("invalid_input", "createTicket: doneWhen must be a shell command");
  const command = doneWhen.trim();
  if (command === "") throw new CoreError("invalid_input", "createTicket: doneWhen must not be empty; omit it for a ticket with no check");
  if (command.includes("\n") || command.includes("\r")) {
    throw new CoreError("invalid_input", "createTicket: doneWhen must be one line: chain the commands with && or ; in one shell command");
  }
  if (command.length > DONE_WHEN_MAX_CHARS) throw new CoreError("invalid_input", `createTicket: doneWhen must be at most ${DONE_WHEN_MAX_CHARS} characters`);
  return command;
}

type Created = { readonly startThread: string; readonly opening?: "pending" | "failed" } &
  ({ readonly created: true; readonly number: number } | { readonly created: false; readonly number?: never });

// One commit: the duplicate check comes first (a table read), then the note (an admission), then the task. A throw
// anywhere rolls all of it back together.
// Creating a Ticket posts nothing and promises nothing. The `pivot.ticket-created` entry is Main's own record of what it
// just did (the create_ticket tool result carries the same facts into the same turn, which is what Main answers from), and
// the only message a Ticket's Thread may get on the core's behalf is the held opening line `hasChannel` controls: with no
// messenger nothing could ever send one, so none is written (pi-durable 1.5.0 needs no new mechanism for this).
async function createTicketIn(tx: Tx, rt: Runtime, ticket: TicketInput, title: string, hasChannel: boolean, answerEntry: string | undefined, openingAfter: string | null | undefined, plan?: { readonly open: boolean }): Promise<Created> {
  const existing = await findTicketIn(tx, ticket.ticketId);
  if (existing) return { created: false, startThread: inputOf(existing).startThread };

  const key = triggerKeyOf(ticket.source, ticket.triggerId);
  const trigger = await tx.doc(TriggerDoc, key, null);
  if (!trigger.received) throw new CoreError("unknown_trigger", `createTicket: the Trigger ${key} was never received`);

  const number = await numberIn(tx, ticket.ticketId);
  const shown = `T-${number}`;
  await rt.root.admit(tx, {
    type: "write",
    requestId: `ticket:${ticket.ticketId}`,
    entry: {
      kind: "pivot.ticket-created",
      data: { ticketId: ticket.ticketId, startThread: ticket.startThread, title, triggerRef: triggerRefOf(ticket.source, ticket.triggerId), hasChannel },
      model: [
        {
          role: "user",
          content: `[ticket ${shown} created from ${triggerRefOf(ticket.source, ticket.triggerId)}; its thread is ${ticket.startThread}] ${title}${plan?.open ? " (Thread opening may still be pending.)" : ""}`,
          timestamp: rt.now(),
        },
      ],
    },
  });

  const thread = await tx.doc(ThreadDoc, threadDocKeyOf(ticket.startThread), null);
  if (plan !== undefined && answerEntry !== undefined) {
    ticket.openingTask = await tx.createTask(rt.openingTask, {
      ticketId: ticket.ticketId, source: ticket.source, triggerId: ticket.triggerId, threadKey: ticket.startThread,
      entry: answerEntry, title, open: plan.open,
    }, { ownership: { kind: "conversation" }, conversationId: rt.root.id, background: true });
    if (plan.open && thread.opening !== "ready") thread.opening = "pending";
  }
  await createFirstPeriod(rt, tx, ticket);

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
  return { created: true, number, startThread: ticket.startThread, ...(thread.opening === "pending" ? { opening: "pending" } : {}) };
}

// The held opening line (outbox.ts `sweepOpenings`): written now, sent only if the Thread is still silent after the delay.
async function holdOpening(tx: Tx, ticket: TicketInput, title: string, now: number, openingAfter: string | null | undefined): Promise<void> {
  const messageId = openingMessageId(ticket.ticketId);
  const receipt = await tx.doc(ReceiptDoc, messageId, null);
  receipt.threadKey = ticket.startThread;
  receipt.text = openingText(await shownIn(tx, ticket.ticketId), title);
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
  // The Ticket's done-when check: one shell command, on one line. It is stored verbatim, so the core refuses what it cannot
  // run as written rather than discovering it at the first ready Report.
  const doneWhen = checkedDoneWhen(input.doneWhen);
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
    const model = input.model;
    const thinkingLevel = input.thinkingLevel;
    if (thinkingLevel !== undefined) {
      rt.executors.checkThinking(executor, "createTicket");
      if (!isThinkingLevel(thinkingLevel)) {
        throw new CoreError("invalid_input", `createTicket: thinkingLevel must be one of ${THINKING_LEVELS.join(", ")}`);
      }
    }
    if (model !== undefined) {
      rt.executors.checkModel(executor, "createTicket");
      if (model === null || typeof model !== "object" || typeof model.provider !== "string" || model.provider === "" || typeof model.model !== "string" || model.model === "") {
        throw new CoreError("invalid_input", "createTicket: model must name a provider and a model id");
      }
      const models = typeof rt.options.models === "function" ? rt.options.models() : rt.options.models;
      if (models.getProvider(model.provider) === undefined || models.getModel(model.provider, model.model) === undefined) {
        throw new CoreError("invalid_input", `createTicket: model "${model.provider}/${model.model}" is not a model Pi's registry knows`);
      }
      if (await models.getAuth(model.provider).catch(() => undefined) === undefined) {
        throw new CoreError("invalid_input", `createTicket: model provider "${model.provider}" has no credential in Pi; log in with pi or configure its apiKey`);
      }
    }
    const stored = await rt.harness.snapshot(TriggerDoc, triggerKeyOf(input.source, input.triggerId), CTX);
    if (!stored?.received) {
      throw new CoreError("unknown_trigger", "createTicket: the Trigger was never received; deliver it through receive first");
    }
    // A Disposition of kind "ticket" means the user typed this Trigger straight into that Ticket (`receive`'s `deliverTo`),
    // so Main taking it as a new Ticket would split one message between two; it may only stop the holder.
    if (stored.disposition !== null && stored.disposition.kind === "ticket") {
      throw new CoreError("trigger_owned", `createTicket: ticket ${stored.disposition.ticketId} already holds this Trigger; only stop_ticket can act on it`);
    }
    // A Trigger whose own Source says it may not start a Ticket (a schedule that came due, given no standing permission for
    // its brief to start work) opens nothing: the brief is still Main's to do or to answer, never a new Ticket's mandate.
    if (stored.mayStart === false) {
      throw new CoreError("no_start_permission", "createTicket: this Trigger's source did not permit starting a Ticket from it; do the brief's own work instead");
    }
    const trigger = triggerFromState(stored);
    // The short title names the work in the person's language; the English slug names only its branch.
    // Both are stored on the input and carried across periods by deliver and retry.
    const title = shortTitle(input.title, input.brief);
    const slug = slugFor(title, input.slug);
    // The language is the person's, read off the message they actually wrote; the brief is Main's writing and may be in
    // another one. A settings `reportLanguage` names it for every Ticket instead of reading it; an empty one names nothing.
    const named = rt.options.reportLanguage;
    const reportLanguage = named === undefined || named === "" ? languageOf(stored.text) : named;
    // Checked before a thread opens, so a workspace Main got wrong costs nothing and Main can ask the person.
    const workspace = input.workspace === undefined ? undefined : await resolveWorkspace(rt, input.workspace, `pivot/${displayIdOf(ticketId, slug)}`);

    // Neither the source nor a home channel can answer: the core makes the Ticket's thread key itself.
    const plan = channel?.planThread?.(trigger);
    let startThread: string = plan?.threadKey ?? (channel ? trigger.threadKeys[0] : `${trigger.source.entry}:t-${ticketId}`);
    if (plan === undefined && channel?.openThread) {
      try {
        startThread = await channel.openThread(trigger, title);
      } catch (error) {
        throw new CoreError("unavailable", `createTicket: the messenger could not open a thread: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
      }
    }

    if (plan === undefined) await rt.failpoint("create.after-open-thread");

    const persist = (openingAfter: string | null | undefined) => rt.telemetry.startSpan({ name: "pivot.create.commit" }, () =>
      rt.harness.commit(
        (tx) => createTicketIn(tx, rt, {
          ticketId,
          source: { entry: input.source.entry },
          triggerId: input.triggerId,
          index,
          startThread,
          brief: input.brief,
          ...(doneWhen === undefined ? {} : { doneWhen }),
          ...(stored.images?.length ? { images: stored.images.map((image) => ({ ...image })) } : {}),
          title,
          slug,
          ...(reportLanguage === undefined ? {} : { reportLanguage }),
          executor,
          ...(model === undefined ? {} : { model: { provider: model.provider, modelId: model.model } }),
          ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
          ...(workspace === undefined ? {} : { workspace }),
          prev: null,
          lane: null,
          base: 0,
          resume: null,
        }, title, channel !== undefined, answerEntry, openingAfter, plan),
        CTX,
      ));
    const created = plan !== undefined ? await persist(undefined) : await rt.lock(threadSendLock(startThread), async () =>
      persist(await openingBoundary(rt, channel, startThread)));
    if (created.created) {
      const source = { entry: input.source.entry };
      rt.emit({ kind: "disposition", source, triggerId: input.triggerId, outcome: "started", ticketIds: [ticketId] });
      rt.emit({ kind: "ticket-opened", ticketId, number: created.number, startThread: makeThreadKey(created.startThread) });
      await rt.failpoint("create.after-commit");
    }
    const { number: _number, ...result } = created;
    return { ticketId, ...result, startThread: makeThreadKey(created.startThread) };
  });
}
