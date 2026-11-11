import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { arr, bool, int, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { threadKey } from "@pivot/extension-api";
import { CoreError } from "./errors.ts";
import { REASON_MAX } from "./handback.ts";
import { parseTriggerRef } from "./ids.ts";
import { titleOf } from "./messages.ts";
import { ticketIdFrom } from "./slug.ts";
import type { Runtime } from "./runtime-context.ts";
import { LIST_MAX_LIMIT, LIVE_STATUSES, TICKET_STATUSES } from "./search.ts";
import type { createTicketTasks } from "./ticket-task.ts";
import { formatHealth, formatPage, formatTicket } from "./view-text.ts";
import { readInstruction } from "./instruction-files.ts";

const REPORT_STATES = ["progress", "idle", "ready", "blocked", "failed", "dropped"] as const;

const text = (value: string, isError = false) => ({
  output: [{ type: "text" as const, text: value }],
  ...(isError ? { isError: true as const } : {}),
});

function failure(error: unknown) {
  if (error instanceof CoreError) return text(`${error.code}: ${error.message}`, true);
  throw error;
}

// The boundary for ticket ids, both ways round (slug.ts). A tool takes either form, `ticketIdFrom` pulls out the bare key
// the core works with; a result names the Ticket as a person reads it, `<slug>-<ticketId>`, and falls back to the id it
// was given when no Ticket answers.
const idOf = (shown: string): string => ticketIdFrom(shown);
async function shownId(runtime: Runtime, ticketId: string): Promise<string> {
  return (await runtime.api.read({ kind: "ticket", ticketId }))?.displayId ?? ticketId;
}

export function createCoreExtensions(runtimeOf: () => Runtime, tasks: ReturnType<typeof createTicketTasks>) {
  const createTicketTool = defineTool({
    name: "create_ticket",
    description: readInstruction("tools/create_ticket.md"),
    parameters: obj({
      triggerRef: str({ description: "The triggerRef shown on the message, extension:instance:triggerId" }),
      brief: str({ description: "What the Executor Session must do, complete enough to work from alone" }),
      title: opt(str({ description: "Short name for the ticket thread" })),
      index: opt(int({ minimum: 0, description: "Separates several tickets from one message; default 0" })),
      executor: opt(str({ description: "The id of the Executor to run it on, from the executors line of the trigger card; omit for the default" })),
    }),
    replay: "safe",
    async execute(args) {
      const parsed = parseTriggerRef(args.triggerRef);
      if (!parsed) return text("invalid_input: triggerRef must look like extension:instance:triggerId", true);
      try {
        const runtime = runtimeOf();
        const result = await runtime.api.createTicket({
          source: parsed.source,
          triggerId: parsed.triggerId,
          brief: args.brief,
          ...(args.title === undefined ? {} : { title: args.title }),
          ...(args.index === undefined ? {} : { index: args.index }),
          ...(args.executor === undefined ? {} : { executor: args.executor }),
        });
        return text(`ticket ${await shownId(runtime, result.ticketId)} ${result.created ? "created" : "already existed"}; its thread is ${result.startThread}; title ${JSON.stringify(args.title ?? titleOf(args.brief))}`);
      } catch (error) {
        return failure(error);
      }
    },
  });

  const deliverTool = defineTool({
    name: "deliver",
    description: readInstruction("tools/deliver.md"),
    parameters: obj({
      triggerRef: str({ description: "The triggerRef of the message to hand over, extension:instance:triggerId" }),
      ticketId: str({ description: "One of the candidate tickets shown with that message, as slug-id or its bare id" }),
      attachThread: opt(bool({ description: "Also follow the message's thread with this ticket; default false" })),
      answers: opt(
        arr(str(), {
          description:
            "Ids of the ticket's open questions this message answers, as listed on the candidate card. Only when the message plainly answers them; never guess. Omit for an ordinary follow-up.",
        }),
      ),
    }),
    replay: "safe",
    async execute(args) {
      const parsed = parseTriggerRef(args.triggerRef);
      if (!parsed) return text("invalid_input: triggerRef must look like extension:instance:triggerId", true);
      try {
        const runtime = runtimeOf();
        const result = await runtime.api.deliver({
          ticketId: idOf(args.ticketId),
          source: parsed.source,
          triggerId: parsed.triggerId,
          ...(args.attachThread === undefined ? {} : { attachThread: args.attachThread }),
          ...(args.answers === undefined ? {} : { answers: args.answers }),
        });
        const follows = result.attached ? "; this thread now follows the ticket" : "";
        const answered = result.answered === undefined ? "" : `; answered ${result.answered.join(", ")}`;
        const shown = await shownId(runtime, result.ticketId);
        if (result.result === "delivered") return text(`ticket ${shown} delivered${answered}${follows}`);
        return text(`ticket ${shown} resumed; it is open again${follows}`);
      } catch (error) {
        return failure(error);
      }
    },
  });

  const replyTool = defineTool({
    name: "reply",
    description: readInstruction("tools/reply.md"),
    parameters: obj({
      threadKey: str({ description: "The thread key to answer in" }),
      text: str({ description: "What to say" }),
    }),
    replay: "safe",
    async execute(args, api) {
      try {
        const { receipt } = await runtimeOf().api.reply({
          threadKey: threadKey(args.threadKey),
          text: args.text,
          idempotencyKey: `tool:${api.taskId}`,
        });
        return text(`message ${receipt.messageId} is ${receipt.status}`);
      } catch (error) {
        return failure(error);
      }
    },
  });

  const stopTool = defineTool({
    name: "stop_ticket",
    description: readInstruction("tools/stop_ticket.md"),
    parameters: obj({
      ticketId: str({ description: "The ticket the person asked to stop, as slug-id or its bare id" }),
    }),
    replay: "safe",
    async execute(args) {
      try {
        const runtime = runtimeOf();
        const result = await runtime.api.stop({ ticketId: idOf(args.ticketId) });
        const shown = await shownId(runtime, result.ticketId);
        if (result.result === "stopped") return text(`ticket ${shown} stopped`);
        if (result.result === "already_stopped") return text(`ticket ${shown} already stopped`);
        return text(`ticket ${shown} already ended as ${result.status}; nothing to stop`);
      } catch (error) {
        return failure(error);
      }
    },
  });

  const retryTool = defineTool({
    name: "retry_ticket",
    description: readInstruction("tools/retry_ticket.md"),
    parameters: obj({
      ticketId: str({ description: "The ticket the person asked to retry, as slug-id or its bare id" }),
      executor: opt(str({ description: "Run the retry on this other Executor (an id from the executors line of the trigger card); omit to retry on the ticket's own" })),
    }),
    replay: "safe",
    async execute(args) {
      try {
        const runtime = runtimeOf();
        const result = await runtime.api.retry({ ticketId: idOf(args.ticketId), ...(args.executor === undefined ? {} : { executor: args.executor }) });
        const shown = await shownId(runtime, result.ticketId);
        if (result.result === "retried") return text(`ticket ${shown} retried as assignment ${result.assignment}`);
        return text(`ticket ${shown} was not retried: it is ${result.status}`);
      } catch (error) {
        return failure(error);
      }
    },
  });

  const limitSchema = opt(int({ minimum: 1, maximum: LIST_MAX_LIMIT, description: `How many tickets to list, 1 to ${LIST_MAX_LIMIT}; default 10` }));
  const cursorSchema = opt(str({ description: "The cursor after next: of the previous answer, to continue the list" }));

  const listTicketsTool = defineTool({
    name: "list_tickets",
    description: readInstruction("tools/list_tickets.md"),
    parameters: obj({ limit: limitSchema, cursor: cursorSchema }),
    replay: "safe",
    async execute(args) {
      try {
        const runtime = runtimeOf();
        const page = await runtime.api.read({
          kind: "tickets",
          where: { status: LIVE_STATUSES },
          ...(args.limit === undefined ? {} : { limit: args.limit }),
          ...(args.cursor === undefined ? {} : { cursor: args.cursor }),
        });
        return text(formatPage(page, runtime.timeZone));
      } catch (error) {
        return failure(error);
      }
    },
  });

  const readTicketTool = defineTool({
    name: "read_ticket",
    description: readInstruction("tools/read_ticket.md"),
    parameters: obj({ ticketId: str({ description: "The ticket id: the slug-id a card, a relay or a list showed, or its bare id" }) }),
    replay: "safe",
    async execute(args) {
      try {
        const runtime = runtimeOf();
        const view = await runtime.api.read({ kind: "ticket", ticketId: idOf(args.ticketId) });
        if (view === undefined) return text(`unknown_ticket: no Ticket ${args.ticketId}`, true);
        return text(formatTicket(view, runtime.timeZone));
      } catch (error) {
        return failure(error);
      }
    },
  });

  const findTicketsTool = defineTool({
    name: "find_tickets",
    description: readInstruction("tools/find_tickets.md"),
    parameters: obj({
      text: opt(str({ description: "Words to look for in the ticket's title, brief, latest report, outcome and questions" })),
      threadKey: opt(str({ description: "A thread key the ticket is subscribed to" })),
      status: opt(arr(oneOf(TICKET_STATUSES), { description: "Only tickets with one of these statuses" })),
      limit: limitSchema,
      cursor: cursorSchema,
    }),
    replay: "safe",
    async execute(args) {
      const words = args.text?.trim() ?? "";
      const statuses = args.status ?? [];
      if (words === "" && args.threadKey === undefined && statuses.length === 0) {
        return text("invalid_input: give text, threadKey or status; list_tickets lists the unfinished tickets", true);
      }
      try {
        const runtime = runtimeOf();
        const page = await runtime.api.read({
          kind: "tickets",
          where: {
            ...(words === "" ? {} : { text: words }),
            ...(args.threadKey === undefined ? {} : { threadKey: threadKey(args.threadKey) }),
            ...(statuses.length === 0 ? {} : { status: statuses }),
          },
          ...(args.limit === undefined ? {} : { limit: args.limit }),
          ...(args.cursor === undefined ? {} : { cursor: args.cursor }),
        });
        return text(formatPage(page, runtime.timeZone));
      } catch (error) {
        return failure(error);
      }
    },
  });

  const readHealthTool = defineTool({
    name: "read_health",
    description: readInstruction("tools/read_health.md"),
    parameters: obj({}),
    replay: "safe",
    async execute() {
      try {
        const runtime = runtimeOf();
        return text(formatHealth(await runtime.api.read({ kind: "health" }), runtime.now(), runtime.timeZone));
      } catch (error) {
        return failure(error);
      }
    },
  });

  const reportTool = defineTool({
    name: "report",
    description: readInstruction("tools/report.md"),
    parameters: obj({
      state: oneOf(REPORT_STATES, { description: "progress, idle, ready, blocked, failed or dropped" }),
      text: str({ description: "The summary a person reads" }),
      evidence: opt(str({ description: "On ready: what you checked (commands run, results)" })),
      question: opt(str({ description: "A question for a person. Work that does not need the answer continues" })),
      blocking: opt(bool({ description: "With question: nothing more can happen until it is answered (implied by state blocked)" })),
      withdraw: opt(arr(str(), { description: "Ids of your open questions you no longer need answered" })),
    }),
    replay: "safe",
    async execute(args, api) {
      const runtime = runtimeOf();
      const ticketId = await runtime.ticketOfConversation(api.conversationId);
      if (ticketId === undefined) return text("invalid_input: this conversation is not the Executor Session of a ticket", true);
      try {
        const result = await runtime.api.report({
          ticketId,
          state: args.state,
          text: args.text,
          ...(args.evidence === undefined ? {} : { evidence: args.evidence }),
          ...(args.question === undefined ? {} : { question: args.question }),
          ...(args.blocking === undefined ? {} : { blocking: args.blocking }),
          ...(args.withdraw === undefined ? {} : { withdraw: args.withdraw }),
        });
        const view = await runtime.api.read({ kind: "ticket", ticketId });
        const tail =
          view === undefined
            ? ""
            : `; status ${view.status}${
                view.questions.length === 0
                  ? ""
                  : `; open questions: ${view.questions.map((item) => `${item.id} (${item.blocking ? "blocking" : "non-blocking"}) ${JSON.stringify(item.text)}`).join("; ")}`
              }`;
        return text(`report ${result.result}; the ticket is ${result.stage}${tail}`);
      } catch (error) {
        return failure(error);
      }
    },
  });

  const progressTool = defineTool({
    name: "progress",
    description: readInstruction("tools/progress.md"),
    parameters: obj({
      step: str({ description: "What you are doing now, in a few words" }),
      detail: opt(str({ description: "The last command you ran, or what you found; optional" })),
      blocker: opt(str({ description: "What a long step is waiting on; optional" })),
    }),
    replay: "safe",
    async execute(args, api) {
      const runtime = runtimeOf();
      const ticketId = await runtime.ticketOfConversation(api.conversationId);
      if (ticketId === undefined) return text("invalid_input: this conversation is not the Executor Session of a ticket", true);
      try {
        const result = await runtime.api.progress({
          ticketId,
          step: args.step,
          ...(args.detail === undefined ? {} : { detail: args.detail }),
          ...(args.blocker === undefined ? {} : { blocker: args.blocker }),
        });
        if (result.result === "relayed") return text("progress relayed; Pivot posts it in the ticket's thread as one status line");
        if (result.result === "ignored") return text("progress not relayed: the ticket ended or its stop was decided");
        const minutes = Math.max(1, Math.ceil(result.waitMs / 60_000));
        const why = result.reason === "unchanged" ? "that is the step the last heartbeat gave" : "a heartbeat went out less than a few minutes ago";
        return text(`progress not relayed: ${why}; keep working and call it again in about ${minutes}m, or report when the step is done`);
      } catch (error) {
        return failure(error);
      }
    },
  });

  const handbackTool = defineTool({
    name: "handback",
    description: readInstruction("tools/handback.md"),
    parameters: obj({
      triggerRef: str({ description: "The triggerRef of the message to hand back, extension:instance:triggerId" }),
      reason: str({ maxLength: REASON_MAX, description: "One sentence: why this message is outside your ticket's work" }),
    }),
    replay: "safe",
    async execute(args, api) {
      const parsed = parseTriggerRef(args.triggerRef);
      if (!parsed) return text("invalid_input: triggerRef must look like extension:instance:triggerId", true);
      const runtime = runtimeOf();
      const ticketId = await runtime.ticketOfConversation(api.conversationId);
      if (ticketId === undefined) return text("invalid_input: this conversation is not the Executor Session of a ticket", true);
      try {
        const result = await runtime.api.handback({ ticketId, source: parsed.source, triggerId: parsed.triggerId, reason: args.reason });
        return text(`ticket ${await shownId(runtime, result.ticketId)} handed the message back; the Main Session decides again`);
      } catch (error) {
        return failure(error);
      }
    },
  });

  return {
    main: defineExtension({ name: "pivot.core", tools: [createTicketTool, deliverTool, replyTool, stopTool, retryTool, listTicketsTool, readTicketTool, findTicketsTool, readHealthTool], tasks: [tasks.Ticket, tasks.Latch] }),
    executor: defineExtension({ name: "pivot.core.executor", tools: [reportTool, progressTool, handbackTool] }),
  };
}
