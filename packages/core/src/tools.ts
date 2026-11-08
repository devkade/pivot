import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { arr, bool, int, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { threadKey } from "@pivot/plugin-sdk";
import { CoreError } from "./errors.ts";
import { REASON_MAX } from "./handback.ts";
import { parseTriggerRef } from "./ids.ts";
import { titleOf } from "./messages.ts";
import type { Runtime } from "./runtime-context.ts";
import { LIST_MAX_LIMIT, LIVE_STATUSES, TICKET_STATUSES } from "./search.ts";
import type { createTicketTasks } from "./ticket-task.ts";
import { formatHealth, formatPage, formatTicket } from "./view-text.ts";

const REPORT_STATES = ["progress", "idle", "ready", "blocked", "failed", "dropped"] as const;

const text = (value: string, isError = false) => ({
  output: [{ type: "text" as const, text: value }],
  ...(isError ? { isError: true as const } : {}),
});

function failure(error: unknown) {
  if (error instanceof CoreError) return text(`${error.code}: ${error.message}`, true);
  throw error;
}

export function createCoreExtensions(runtimeOf: () => Runtime, tasks: ReturnType<typeof createTicketTasks>) {
  const createTicketTool = defineTool({
    name: "create_ticket",
    description:
      "Hand a piece of work to an Executor Session. Pass the triggerRef of the message that asked for it and a self-contained brief. Repeating the call for the same triggerRef never creates a second ticket.",
    parameters: obj({
      triggerRef: str({ description: "The triggerRef shown on the message, plugin:instance:triggerId" }),
      brief: str({ description: "What the Executor Session must do, complete enough to work from alone" }),
      title: opt(str({ description: "Short name for the ticket thread" })),
      index: opt(int({ minimum: 0, description: "Separates several tickets from one message; default 0" })),
      executor: opt(str({ description: "The id of the Executor to run it on, from the executors line of the trigger card; omit for the default" })),
    }),
    replay: "safe",
    async execute(args) {
      const parsed = parseTriggerRef(args.triggerRef);
      if (!parsed) return text("invalid_input: triggerRef must look like plugin:instance:triggerId", true);
      try {
        const result = await runtimeOf().api.createTicket({
          source: parsed.source,
          triggerId: parsed.triggerId,
          brief: args.brief,
          ...(args.title === undefined ? {} : { title: args.title }),
          ...(args.index === undefined ? {} : { index: args.index }),
          ...(args.executor === undefined ? {} : { executor: args.executor }),
        });
        return text(`ticket ${result.ticketId} ${result.created ? "created" : "already existed"}; its thread is ${result.startThread}; title ${JSON.stringify(args.title ?? titleOf(args.brief))}`);
      } catch (error) {
        return failure(error);
      }
    },
  });

  const deliverTool = defineTool({
    name: "deliver",
    description:
      "Hand a person's message to an existing ticket's Executor Session. It joins running work, or reopens a ticket that ended as completed or dropped (the same ticket continues); a stopped ticket cannot take messages. Pass attachThread only when the message explicitly points at the ticket (the candidate says via: reference) and the person wants the work continued there; never for similar topics.",
    parameters: obj({
      triggerRef: str({ description: "The triggerRef of the message to hand over, plugin:instance:triggerId" }),
      ticketId: str({ description: "One of the candidate tickets shown with that message" }),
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
      if (!parsed) return text("invalid_input: triggerRef must look like plugin:instance:triggerId", true);
      try {
        const result = await runtimeOf().api.deliver({
          ticketId: args.ticketId,
          source: parsed.source,
          triggerId: parsed.triggerId,
          ...(args.attachThread === undefined ? {} : { attachThread: args.attachThread }),
          ...(args.answers === undefined ? {} : { answers: args.answers }),
        });
        const follows = result.attached ? "; this thread now follows the ticket" : "";
        const answered = result.answered === undefined ? "" : `; answered ${result.answered.join(", ")}`;
        if (result.result === "delivered") return text(`ticket ${result.ticketId} delivered${answered}${follows}`);
        return text(`ticket ${result.ticketId} resumed; it is open again${follows}`);
      } catch (error) {
        return failure(error);
      }
    },
  });

  const replyTool = defineTool({
    name: "reply",
    description:
      "Send text to a person in a messenger thread. Use the thread key shown in the message or report. Each call posts once.",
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
    description:
      "A person asked to stop a ticket's work for good. A stopped ticket never resumes and cannot take messages. Use it only when the person clearly asks to stop, cancel or abort that ticket; never because topics look similar. Stopping an already finished ticket changes nothing.",
    parameters: obj({
      ticketId: str({ description: "The ticket the person asked to stop" }),
    }),
    replay: "safe",
    async execute(args) {
      try {
        const result = await runtimeOf().api.stop({ ticketId: args.ticketId });
        if (result.result === "stopped") return text(`ticket ${result.ticketId} stopped`);
        if (result.result === "already_stopped") return text(`ticket ${result.ticketId} already stopped`);
        return text(`ticket ${result.ticketId} already ended as ${result.status}; nothing to stop`);
      } catch (error) {
        return failure(error);
      }
    },
  });

  const retryTool = defineTool({
    name: "retry_ticket",
    description:
      "Run a ticket again after it failed: its Executor reported failed, or it was cut off by too many restarts. It does not take new instructions; deliver a message for that. A stopped ticket cannot be retried.",
    parameters: obj({
      ticketId: str({ description: "The ticket the person asked to retry" }),
      executor: opt(str({ description: "Run the retry on this other Executor (an id from the executors line of the trigger card); omit to retry on the ticket's own" })),
    }),
    replay: "safe",
    async execute(args) {
      try {
        const result = await runtimeOf().api.retry({ ticketId: args.ticketId, ...(args.executor === undefined ? {} : { executor: args.executor }) });
        if (result.result === "retried") return text(`ticket ${result.ticketId} retried as assignment ${result.assignment}`);
        return text(`ticket ${result.ticketId} was not retried: it is ${result.status}`);
      } catch (error) {
        return failure(error);
      }
    },
  });

  const limitSchema = opt(int({ minimum: 1, maximum: LIST_MAX_LIMIT, description: `How many tickets to list, 1 to ${LIST_MAX_LIMIT}; default 10` }));
  const cursorSchema = opt(str({ description: "The cursor after next: of the previous answer, to continue the list" }));

  const listTicketsTool = defineTool({
    name: "list_tickets",
    description:
      "List the tickets that are not finished, with their status and any open question, plus counts of every status including the finished ones. Use it to answer 'what is the status', before answering from memory: your earlier messages may have been compacted.",
    parameters: obj({ limit: limitSchema, cursor: cursorSchema }),
    replay: "safe",
    async execute(args) {
      try {
        const page = await runtimeOf().api.read({
          kind: "tickets",
          where: { status: LIVE_STATUSES },
          ...(args.limit === undefined ? {} : { limit: args.limit }),
          ...(args.cursor === undefined ? {} : { cursor: args.cursor }),
        });
        return text(formatPage(page));
      } catch (error) {
        return failure(error);
      }
    },
  });

  const readTicketTool = defineTool({
    name: "read_ticket",
    description: "Read one ticket in detail by its id (from a message, a card or a list): status, threads, times, brief, latest report, outcome and open questions.",
    parameters: obj({ ticketId: str({ description: "The ticket id" }) }),
    replay: "safe",
    async execute(args) {
      try {
        const view = await runtimeOf().api.read({ kind: "ticket", ticketId: args.ticketId });
        if (view === undefined) return text(`unknown_ticket: no Ticket ${args.ticketId}`, true);
        return text(formatTicket(view));
      } catch (error) {
        return failure(error);
      }
    },
  });

  const findTicketsTool = defineTool({
    name: "find_tickets",
    description:
      "Find earlier tickets, finished ones included, by words from the person's request or by a thread. Try distinctive words; try again with other words if nothing matches. Never pick a ticket by topic alone: confirm with read_ticket, and ask the person when more than one fits.",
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
        const page = await runtimeOf().api.read({
          kind: "tickets",
          where: {
            ...(words === "" ? {} : { text: words }),
            ...(args.threadKey === undefined ? {} : { threadKey: threadKey(args.threadKey) }),
            ...(statuses.length === 0 ? {} : { status: statuses }),
          },
          ...(args.limit === undefined ? {} : { limit: args.limit }),
          ...(args.cursor === undefined ? {} : { cursor: args.cursor }),
        });
        return text(formatPage(page));
      } catch (error) {
        return failure(error);
      }
    },
  });

  const readHealthTool = defineTool({
    name: "read_health",
    description: "Read the health of Pivot's parts, such as the messenger connection, one line per part.",
    parameters: obj({}),
    replay: "safe",
    async execute() {
      try {
        const runtime = runtimeOf();
        return text(formatHealth(await runtime.api.read({ kind: "health" }), runtime.now()));
      } catch (error) {
        return failure(error);
      }
    },
  });

  const reportTool = defineTool({
    name: "report",
    description:
      "Report the state of your ticket. When the work is finished and you have checked it yourself, report ready with a summary a person can read and the evidence of your checks. To ask a person something while you keep working, report progress with a question; if nothing more can happen until they answer or act, report blocked (with the question). Report idle when there is nothing to do until the next message. Use withdraw with the ids of questions you no longer need answered. The result lists the open questions with their ids.",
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

  const handbackTool = defineTool({
    name: "handback",
    description:
      "Return a message that was handed to you but is not part of this ticket's work, with one sentence saying why. The core gives it back to the Main Session as a candidate; never drop an unrelated message silently.",
    parameters: obj({
      triggerRef: str({ description: "The triggerRef of the message to hand back, plugin:instance:triggerId" }),
      reason: str({ maxLength: REASON_MAX, description: "One sentence: why this message is outside your ticket's work" }),
    }),
    replay: "safe",
    async execute(args, api) {
      const parsed = parseTriggerRef(args.triggerRef);
      if (!parsed) return text("invalid_input: triggerRef must look like plugin:instance:triggerId", true);
      const runtime = runtimeOf();
      const ticketId = await runtime.ticketOfConversation(api.conversationId);
      if (ticketId === undefined) return text("invalid_input: this conversation is not the Executor Session of a ticket", true);
      try {
        const result = await runtime.api.handback({ ticketId, source: parsed.source, triggerId: parsed.triggerId, reason: args.reason });
        return text(`ticket ${result.ticketId} handed the message back; the Main Session decides again`);
      } catch (error) {
        return failure(error);
      }
    },
  });

  return {
    main: defineExtension({ name: "pivot.core", tools: [createTicketTool, deliverTool, replyTool, stopTool, retryTool, listTicketsTool, readTicketTool, findTicketsTool, readHealthTool], tasks: [tasks.Ticket, tasks.Latch] }),
    executor: defineExtension({ name: "pivot.core.executor", tools: [reportTool, handbackTool] }),
  };
}
