import type { Context } from "@earendil-works/chord/context";
import { configure, defineTool, type ConversationId, type SettledSubmissionRecord, type ToolExecutionApi, type ToolRegistration } from "@earendil-works/pi-durable";
import { obj, opt, str, type Static } from "@earendil-works/pi-schema";
import { readGraph, updateProgress, type CriterionNode } from "@pivot/extension-api";
import { changedPaths, snapshotTree, writesCover } from "./change.ts";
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

async function nodeOf(cwd: string | undefined, node: string): Promise<{ readonly found: CriterionNode; readonly all: readonly CriterionNode[] } | string> {
  const read = cwd === undefined ? undefined : await readGraph(cwd);
  if (read?.kind !== "graph") {
    return `delegate was given node "${node}", but this work has no readable graph. Plan one with \`graph\`, or leave \`node\` out.`;
  }
  const found = read.graph.nodes.find((entry) => entry.id === node);
  if (found === undefined) return `There is no node "${node}". The nodes are: ${read.graph.nodes.map((entry) => entry.id).join(", ")}.`;
  return { found, all: read.graph.nodes };
}

interface Run {
  readonly node: string | undefined;
  readonly siblings: Set<string>;
  withoutNode: boolean;
}

const running = new Map<string, Set<Run>>();

function enter(cwd: string, node: string | undefined): Run {
  const mine: Run = { node, siblings: new Set(), withoutNode: false };
  const others = running.get(cwd) ?? new Set<Run>();
  for (const other of others) {
    if (other.node === undefined) mine.withoutNode = true;
    else mine.siblings.add(other.node);
    if (node === undefined) other.withoutNode = true;
    else other.siblings.add(node);
  }
  others.add(mine);
  running.set(cwd, others);
  return mine;
}

function leave(cwd: string, mine: Run): void {
  const others = running.get(cwd);
  others?.delete(mine);
  if (others?.size === 0) running.delete(cwd);
}

const SHOWN_PATHS = 20;

function listed(paths: readonly string[]): string {
  return paths.length <= SHOWN_PATHS ? paths.join(", ") : `${paths.slice(0, SHOWN_PATHS).join(", ")} and ${paths.length - SHOWN_PATHS} more`;
}

function changeLines(run: Run, owner: CriterionNode | undefined, all: readonly CriterionNode[], changed: readonly string[]) {
  const siblingNodes = all.filter((entry) => run.siblings.has(entry.id));
  const mine = changed.filter((path) => !siblingNodes.some((entry) => writesCover(entry.writes ?? [], path)));
  const outside = owner === undefined ? [] : mine.filter((path) => !writesCover(owner.writes ?? [], path));
  const excluded = run.siblings.size === 0 ? "" : ` Writes of concurrent siblings (${[...run.siblings].join(", ")}) are excluded.`;
  const unknown = run.withoutNode ? " A concurrent delegation without a node ran, so some of these may be its." : "";
  const lines: string[] = [];
  if (owner === undefined) lines.push(`Files changed by this delegation: ${mine.length === 0 ? "none" : listed(mine)}.${excluded}${unknown}`);
  else if (outside.length > 0) lines.push(`Wrote outside node ${owner.id}'s writes: ${listed(outside)}.${excluded}${unknown}`);
  return { lines, mine, outside };
}

export function describeSubagents(loaded: LoadedSubagents): string {
  const list = formatSubagentsForPrompt(loaded.subagents.filter((entry) => !judges(entry)));
  const head =
    "Delegate one self-contained piece of work to a subagent and get its answer back. When the task is a node of the graph, pass its id as `node`: delegate records the node in_progress, then claimed with the files the child changed, or failed when the child gives no answer. The result lists the files the child changed, or the ones written outside the node's `writes`.";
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
      const node = args.node;
      const graphNode = node === undefined ? undefined : await nodeOf(cwd, node);
      if (typeof graphNode === "string") return refused(graphNode);
      if (cwd !== undefined && node !== undefined) {
        await updateProgress(cwd, (progress) => ({ ...progress, [node]: { status: "in_progress", note: `delegated to ${chosen.name}` } }));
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
      const active = cwd === undefined ? undefined : { cwd, run: enter(cwd, node) };
      try {
        const before = active === undefined ? undefined : await snapshotTree(active.cwd);
        let settled: SettledSubmissionRecord;
        try {
          settled = await (await handle.submit(request, context)).wait(context);
        } catch (error) {
          if (cwd !== undefined && node !== undefined) await recordNode(cwd, node, { status: "failed", note: `the ${chosen.name} child threw: ${String(error).slice(0, NOTE_CHARS)}` });
          throw error;
        }

        const text = await settledText(settled, api, child.id, context);
        const after = active === undefined || before === undefined ? undefined : await snapshotTree(active.cwd);
        const changed = active === undefined || before === undefined || after === undefined ? undefined : await changedPaths(active.cwd, before, after);
        const siblingsRead = graphNode === undefined && active !== undefined && active.run.siblings.size > 0 ? await readGraph(active.cwd) : undefined;
        const nodes = graphNode?.all ?? (siblingsRead?.kind === "graph" ? siblingsRead.graph.nodes : []);
        const seen = active === undefined || changed === undefined ? undefined : changeLines(active.run, graphNode?.found, nodes, changed);
        if (cwd !== undefined && node !== undefined) {
          const reason = settled.status === "unanswered" ? text : text === "" ? `the ${chosen.name} child ended without an answer` : undefined;
          const artifact = seen === undefined || seen.mine.length === 0 ? {} : { artifact: listed(seen.mine) };
          await recordNode(cwd, node, reason === undefined ? { status: "claimed", ...artifact, note: text.slice(0, NOTE_CHARS) } : { status: "failed", ...artifact, note: reason.slice(0, NOTE_CHARS) });
        }
        const missingNote =
          missing.length === 0 ? "" : `\n\n(this Executor has no installed tool named ${missing.join(", ")}; check the role file's \`tools:\`)`;
        const lines = seen === undefined || seen.lines.length === 0 ? "" : `\n\n${seen.lines.join("\n")}`;
        const files = seen === undefined ? {} : { changedFiles: seen.mine, ...(seen.outside.length === 0 ? {} : { outsideWrites: seen.outside }) };
        return {
          output: [{ type: "text" as const, text: (text === "" ? `${chosen.name} finished without an answer.` : text) + missingNote + lines }],
          structuredOutput: { conversationId: child.id, subagent: chosen.name, text, ...(missing.length === 0 ? {} : { missingTools: missing }), ...files },
          details: { conversationId: child.id, subagent: chosen.name, ...(node === undefined ? {} : { node }), ...files },
        };
      } finally {
        if (active !== undefined) leave(active.cwd, active.run);
      }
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
