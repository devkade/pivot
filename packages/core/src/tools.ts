import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { bool, int, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { threadKey } from "@pivot/plugin-sdk";
import { CoreError } from "./errors.ts";
import { parseTriggerRef } from "./ids.ts";
import type { Runtime } from "./runtime-context.ts";
import type { createTicketTasks } from "./ticket-task.ts";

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
        });
        return text(`ticket ${result.ticketId} ${result.created ? "created" : "already existed"}; its thread is ${result.startThread}`);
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
        });
        const follows = result.attached ? "; this thread now follows the ticket" : "";
        if (result.result === "delivered") return text(`ticket ${result.ticketId} delivered${follows}`);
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

  const reportTool = defineTool({
    name: "report",
    description:
      "Report the state of your ticket. When the work is finished and you have checked it yourself, report ready with a summary a person can read and the evidence of your checks.",
    parameters: obj({
      state: oneOf(REPORT_STATES, { description: "progress, idle, ready, blocked, failed or dropped" }),
      text: str({ description: "The summary a person reads" }),
      evidence: opt(str({ description: "On ready: what you checked (commands run, results)" })),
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
        });
        return text(`report ${result.result}; the ticket is ${result.stage}`);
      } catch (error) {
        return failure(error);
      }
    },
  });

  return {
    main: defineExtension({ name: "pivot.core", tools: [createTicketTool, deliverTool, replyTool], tasks: [tasks.Ticket, tasks.Latch] }),
    executor: defineExtension({ name: "pivot.core.executor", tools: [reportTool] }),
  };
}
