import { configure, defineTool, type ToolRegistration } from "@earendil-works/pi-durable";
import { obj, str, type Static } from "@earendil-works/pi-schema";
import type { LoadedSubagents, LoadedSubagent } from "./subagents.ts";
import { formatSubagentsForPrompt } from "./subagents.ts";

export const delegateParameters = obj({
  subagent: str({ description: "Which subagent runs this: one named in this tool's description" }),
  task: str({ description: "The work, self-contained: what to do, which files to read and write, and what done looks like" }),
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

export function describeSubagents(loaded: LoadedSubagents): string {
  const list = formatSubagentsForPrompt(loaded.subagents.filter((entry) => !judges(entry)));
  const head = "Delegate one self-contained piece of work to a subagent and get its answer back.";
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
      const settled = await (await handle.submit(request, context)).wait(context);

      const text = settledText(settled);
      const missingNote =
        missing.length === 0 ? "" : `\n\n(this Executor has no installed tool named ${missing.join(", ")}; check the role file's \`tools:\`)`;
      return {
        output: [{ type: "text", text: (text === "" ? `${chosen.name} finished without an answer.` : text) + missingNote }],
        structuredOutput: { conversationId: child.id, subagent: chosen.name, text, ...(missing.length === 0 ? {} : { missingTools: missing }) },
      };
    },
  });
}

function settledText(settled: unknown): string {
  const value = settled as { status?: string; type?: string; answer?: unknown; reason?: string; text?: string };
  if (typeof value.text === "string" && value.text !== "") return value.text;
  if (value.status === "done") {
    const answer = value.answer as { text?: string; output?: readonly { type: string; text?: string }[] } | undefined;
    if (typeof answer?.text === "string") return answer.text;
    const first = answer?.output?.find((part) => part.type === "text" && typeof part.text === "string");
    if (first?.text !== undefined) return first.text;
    return "";
  }
  if (typeof value.reason === "string") return `The ${value.reason} stopped this child before it answered.`;
  return "";
}

