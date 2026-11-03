import { createFakeExecutorConversation, type ReportDraft, type ScriptOptions } from "@pivot/plugin-sdk/testing";
import type { ExecutorContext, ExecutorPlugin, PluginCore, RunOutcome } from "@pivot/plugin-sdk";
import { createDurableExecutor, type DurableExecutor } from "../src/index.ts";

interface Script {
  readonly reports: readonly ReportDraft[];
  readonly gate?: Promise<void>;
}

// Plays the core around the plugin: one conversation per Ticket (the core hands each call the Ticket's context), each run
// takes the next scripted Reports and sends them through core.report as the model's `report` tool would. `stop` aborts
// the Ticket's conversation, as the core does before it calls plugin.stop.
export function makeDurableAdapter() {
  const executor: DurableExecutor = createDurableExecutor({ workRoot: "/tmp/pivot-work", agentHome: "/tmp/pivot-home" });
  const scripts = new Map<string, Script[]>();
  const aborted = new Set<string>();
  const running = new Set<Promise<RunOutcome>>();
  const conversations = new Map<string, ReturnType<typeof createFakeExecutorConversation>>();
  let core: PluginCore | undefined;

  function conversationFor(ticketId: string) {
    let conversation = conversations.get(ticketId);
    if (!conversation) {
      conversation = createFakeExecutorConversation(async () => {
        const next = scripts.get(ticketId)?.shift();
        if (next?.gate) await next.gate;
        if (aborted.has(ticketId)) return { status: "aborted", reported: false };
        let reported = false;
        for (const draft of next?.reports ?? []) {
          if (aborted.has(ticketId)) return { status: "aborted", reported };
          await core!.report({ ticketId, ...draft });
          reported = true;
        }
        return { status: "answered", reported };
      });
      const submit = conversation.submit.bind(conversation);
      conversations.set(ticketId, Object.assign(conversation, {
        async submit(input: string, key: string) {
          const run = await submit(input, key);
          running.add(run.outcome);
          void run.outcome.finally(() => running.delete(run.outcome));
          return run;
        },
      }));
    }
    return conversations.get(ticketId)!;
  }

  const contextFor = (ticketId: string, base: ExecutorContext): ExecutorContext => ({ core: base.core, conversation: conversationFor(ticketId) });
  const plugin: ExecutorPlugin = {
    kind: "executor",
    name: executor.name,
    agentProfile: (assignment) => executor.agentProfile!(assignment),
    start: (assignment, context) => executor.start(assignment, contextFor(assignment.ticketId, context)),
    deliver: (ticketId, input, context) => executor.deliver(ticketId, input, contextFor(ticketId, context)),
    async stop(ticketId, context) {
      aborted.add(ticketId);
      await executor.stop(ticketId, contextFor(ticketId, context));
    },
  };
  return {
    plugin,
    executor,
    conversationFor,
    contextFor: (c: PluginCore): ExecutorContext => {
      core = c;
      return { core: c };
    },
    driver: {
      script(ticketId: string, reports: readonly ReportDraft[], options?: ScriptOptions) {
        const queue = scripts.get(ticketId) ?? [];
        queue.push({ reports, gate: options?.gate });
        scripts.set(ticketId, queue);
      },
      async settle() {
        while (running.size > 0) {
          await Promise.allSettled([...running]);
          await executor.whenIdle();
        }
        await executor.whenIdle();
      },
    },
  };
}

