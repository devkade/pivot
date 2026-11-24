import type { Context } from "@earendil-works/chord";
import { configure, defineTool, type ConversationId, type SettledSubmissionRecord, type ToolExecutionApi, type ToolRegistration } from "@earendil-works/pi-durable";
import { obj, opt, str, type Static } from "@earendil-works/pi-schema";
import { readGraph, updateProgress } from "@pivot/extension-api";
import type { LoadedSubagents, LoadedSubagent } from "./subagents.ts";
import { formatSubagentsForPrompt } from "./subagents.ts";
import { answerText, entriesOf } from "./transcript.ts";

export const delegateParameters = obj({
  subagent: str({ description: "Which subagent runs this: one named in this tool's description" }),
  task: str({ description: "The work, self-contained: what to do, which files to read and write, and what done looks like" }),
  node: opt(str({ description: "The id of the graph node this task is. Delegate records it in_progress, then claimed or failed" })),
});
export type DelegateArgs = Static<typeof delegateParameters>;

export interface DelegatedChild {
  readonly conversationId: string;
  readonly subagent: string;
  readonly text: string;
}

export function judges(subagent: LoadedSubagent): boolean {
  return subagent.tools.includes("verdict");
}

export function selfExtensionName(packageName: string, entryId: string): string {
  return `${packageName}__${entryId}__agent`;
}

export interface DelegateDeps {
  subagents(): LoadedSubagents;
  removeExtensions: readonly string[];
}

const NOTE_CHARS = 300;

function refused(text: string) {
  return { output: [{ type: "text" as const, text }], isError: true };
}

async function nodeRefusal(cwd: string | undefined, node: string): Promise<string | undefined> {
  const read = cwd === undefined ? undefined : await readGraph(cwd);
  if (read?.kind !== "graph") {
    return `delegate was given node "${node}", but this work has no readable graph. Plan one with \`graph\`, or leave \`node\` out.`;
  }
  const ids = read.graph.nodes.map((entry) => entry.id);
  return ids.includes(node) ? undefined : `There is no node "${node}". The nodes are: ${ids.join(", ")}.`;
}

export function describeSubagents(loaded: LoadedSubagents): string {
  const list = formatSubagentsForPrompt(loaded.subagents.filter((entry) => !judges(entry)));
  const head =
    "Delegate one self-contained piece of work to a subagent and get its answer back. When the task is a node of the graph, pass its id as `node`: delegate records the node in_progress, then claimed, or failed when the child gives no answer.";
  return list === "" ? `${head}\n\nNo subagents are configured, so this tool has nothing to run.` : `${head}\n\n${list}`;
}

export function delegateTool(deps: DelegateDeps): ToolRegistration {
  return defineTool({
    name: "delegate",
    description: describeSubagents(deps.subagents()),
    parameters: delegateParameters,
    replay: "safe",
    async execute(args, api, context) {
      const { subagents } = deps.subagents();
      const chosen = subagents.find((candidate) => candidate.name === args.subagent);
      if (chosen === undefined) {
        const known = subagents.map((candidate) => candidate.name);
        return {
          output: [
            {
              type: "text",
              text:
                known.length === 0
                  ? "No subagents are configured on this Executor, so nothing can be delegated. Do the work yourself."
                  : `Unknown subagent "${args.subagent}". The subagents are: ${known.join(", ")}.`,
            },
          ],
          isError: true,
        };
      }

      if (judges(chosen)) {
        return {
          output: [{ type: "text", text: `${chosen.name} judges work, and judging is not delegated: call \`review\`, which builds the reviewer's input itself.` }],
          isError: true,
        };
      }

      const cwd = api.env?.cwd;
      if (args.node !== undefined) {
        const refusal = await nodeRefusal(cwd, args.node);
        if (refusal !== undefined) return refused(refusal);
        await updateProgress(cwd!, (progress) => ({ ...progress, [args.node!]: { status: "in_progress", note: `delegated to ${chosen.name}` } }));
      }

      const missing: string[] = [];
      const child = await api.commit(async (tx) => {
        const existing = (await tx.scanConversations({ ownerTaskId: api.taskId }, 1)).items[0];
        if (existing !== undefined) return { id: existing.id, created: false };
        const created = await tx.createConversation({ ownership: { kind: "task", taskId: api.taskId } });
        const installed = api.registry.tools();
        const wanted = chosen.tools.flatMap((name) => {
          const found = installed.find((entry) => entry.tool.name === name);
          if (found === undefined) {
            missing.push(name);
            return [];
          }
          return [found.tool];
        });
        const removed = deps.removeExtensions.flatMap((name) => {
          const extension = api.registry.extension(name);
          return extension === undefined ? [] : [extension];
        });
        await configure(tx, created.id, {
          tools: wanted,
          ...(chosen.prompt === undefined ? {} : { instructions: chosen.prompt }),
          ...(chosen.model === undefined ? {} : { model: chosen.model }),
          maxTurns: chosen.maxTurns,
          extensions: removed.length === 0 ? undefined : { remove: removed },
        });
        return { id: created.id, created: true };
      }, context);

      await api.details({ conversationId: child.id, subagent: chosen.name }, context);

      const handle = await api.conversation(child.id, context);
      if (handle === undefined) {
        return { output: [{ type: "text", text: `The ${chosen.name} child could not be opened.` }], isError: true };
      }
      const request = { type: "input" as const, content: args.task, requestId: `delegate:${child.id}` };
      let settled: SettledSubmissionRecord;
      try {
        settled = await (await handle.submit(request, context)).wait(context);
      } catch (error) {
        if (args.node !== undefined) await recordNode(cwd!, args.node, { status: "failed", note: `the ${chosen.name} child threw: ${String(error).slice(0, NOTE_CHARS)}` });
        throw error;
      }

      const text = await settledText(settled, api, child.id, context);
      if (args.node !== undefined) {
        const reason = settled.status === "unanswered" ? text : text === "" ? `the ${chosen.name} child ended without an answer` : undefined;
        await recordNode(cwd!, args.node, reason === undefined ? { status: "claimed", note: text.slice(0, NOTE_CHARS) } : { status: "failed", note: reason.slice(0, NOTE_CHARS) });
      }
      const missingNote =
        missing.length === 0 ? "" : `\n\n(this Executor has no installed tool named ${missing.join(", ")}; check the role file's \`tools:\`)`;
      return {
        output: [{ type: "text", text: (text === "" ? `${chosen.name} finished without an answer.` : text) + missingNote }],
        structuredOutput: { conversationId: child.id, subagent: chosen.name, text, ...(missing.length === 0 ? {} : { missingTools: missing }) },
      };
    },
  });
}

async function recordNode(cwd: string, node: string, entry: { status: "claimed" | "failed"; artifact?: string; note: string }): Promise<void> {
  await updateProgress(cwd, (progress) => ({ ...progress, [node]: entry }));
}

async function settledText(settled: SettledSubmissionRecord, api: ToolExecutionApi, childId: ConversationId, context: Context): Promise<string> {
  if (settled.status === "unanswered") return `The ${settled.reason} stopped this child before it answered.`;
  return answerText(await entriesOf(api, childId, context), settled.answer);
}
