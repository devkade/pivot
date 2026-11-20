// `delegate`: one tool that runs any role. A child is a Durable conversation owned by this tool call, configured from the
// role file rather than from the parent's settings — which is what makes "reviewer" a role and not a special case.
//
// Three things are removed from every child, and the reason each exists:
//   - `pivot.core.executor` carries `report` and `progress`. A child holding it could end the Ticket its parent is still
//     working on, which is the hazard the whole design exists to contain.
//   - this entry's own Durable extension. Without that, a child can delegate again, and P8 says one level.
//   - nothing else. The role's `tools` list decides the rest, and `tools: [...]` enables exactly what it names.
import { configure, defineTool, type ToolRegistration } from "@earendil-works/pi-durable";
import { obj, str, opt, type Static } from "@earendil-works/pi-schema";
import type { LoadedSubagents, LoadedSubagent } from "./subagents.ts";
import { readLedger, recordChild } from "./ledger.ts";
import { formatSubagentsForPrompt } from "./subagents.ts";

// The tool's arguments. `acceptance` and `changed` are how a judging role is told what to judge and what to look at; a
// building role ignores them, which is why they are optional rather than required per role.
export const delegateParameters = obj({
  role: str({ description: "Which role runs this: one of the roles listed in this tool's description" }),
  task: str({ description: "The work, self-contained: what to do, which files to read and write, and what done looks like" }),
  acceptance: opt(str({ description: "For a judging role: the criteria the work is judged against" })),
  changed: opt(str({ description: "For a judging role: what changed, as paths or a diff, since the work started" })),
});
export type DelegateArgs = Static<typeof delegateParameters>;

// What a coordinator gets back. `text` is the child's last words; `verdict` says whether it judged rather than built.
export interface DelegatedChild {
  readonly conversationId: string;
  readonly subagent: string;
  readonly text: string;
  readonly calledVerdict: boolean;
}

// The child's first input: the subagent's prompt is its instructions, so this carries only the work.
export function taskInputFor(args: DelegateArgs): string {
  const parts = [args.task];
  if (args.acceptance !== undefined) parts.push(`Acceptance criteria:\n${args.acceptance}`);
  if (args.changed !== undefined) parts.push(`What changed:\n${args.changed}`);
  return parts.join("\n\n");
}

// The Durable extension name this entry installs under, from the package and entry id (`compose.ts:92-93`). A child must
// drop the very extension that provides `delegate`, so the tool needs its own name.
export function selfExtensionName(packageName: string, entryId: string): string {
  return `${packageName}__${entryId}__agent`;
}

export interface DelegateDeps {
  // The subagents loaded at start. Passed as a function so a reload between calls is seen.
  subagents(): LoadedSubagents;
  // The extension names removed from every child.
  removeExtensions: readonly string[];
  // The subagent names that may judge, i.e. whose tools include `verdict`.
  judging?: ReadonlySet<string>;
}

// The tool a coordinator calls. Its description is the only place it learns which subagents exist, so the entry rebuilds
// this tool when the set changes rather than rendering it per call: a description is fixed when a request is prepared.
// What the coordinator reads: one line per role, because a tool's description is the only place it learns they exist.
export function describeSubagents(loaded: LoadedSubagents): string {
  const list = formatSubagentsForPrompt(loaded.subagents);
  const head = "Delegate one self-contained piece of work to a subagent and get its answer back.";
  return list === "" ? `${head}\n\nNo subagents are configured, so this tool has nothing to run.` : `${head}\n\n${list}`;
}

export function delegateTool(deps: DelegateDeps): ToolRegistration {
  return defineTool({
    name: "delegate",
    // The description is the only place a coordinator learns which roles exist, so the entry rebuilds this tool when the
    // role set changes rather than rendering it per call: a tool's description is fixed when the request is prepared.
    description: describeSubagents(deps.subagents()),
    parameters: delegateParameters,
    // A rerun after a crash finds the same child by its owner task id, so the work is not done twice.
    replay: "safe",
    async execute(args, api, context) {
      const { subagents } = deps.subagents();
      const chosen = subagents.find((candidate) => candidate.name === args.role);
      if (chosen === undefined) {
        const known = subagents.map((candidate) => candidate.name);
        return {
          output: [
            {
              type: "text",
              text:
                known.length === 0
                  ? "No subagents are configured on this Executor, so nothing can be delegated. Do the work yourself."
                  : `Unknown subagent "${args.role}". The subagents are: ${known.join(", ")}.`,
            },
          ],
          isError: true,
        };
      }

      const missing: string[] = [];
      const child = await api.commit(async (tx) => {
        // The ownership index remembers a child created before a crash, so a rerun reuses it instead of spawning a
        // second (`README.md:728-735`).
        const existing = (await tx.scanConversations({ ownerTaskId: api.taskId }, 1)).items[0];
        if (existing !== undefined) return { id: existing.id, created: false };
        const created = await tx.createConversation({ ownership: { kind: "task", taskId: api.taskId } });
        // `configure` takes tool *objects*, not names (`harness/agent.js:144-146` reads `.name` off each), so the role's
        // names are resolved against the installed set. A name that resolves to nothing is a role typo: it is dropped
        // rather than silently enabling everything, and the tool reports it back.
        const installed = api.registry.tools();
        const wanted = chosen.tools.flatMap((name) => {
          const found = installed.find((entry) => entry.tool.name === name);
          if (found === undefined) {
            missing.push(name);
            return [];
          }
          return [found.tool];
        });
        // The same is true of `extensions`: an object of `Extension` values, not names. A name that is not installed is
        // skipped, because there is nothing to remove.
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

      // Record the child so `verdict` can tell it from its parent. Written only when the child was just created: a
      // reused child from a rerun is already recorded, and rewriting it would be a second writer for no change.
      if (child.created) {
        const cwd = api.env?.cwd;
        if (cwd !== undefined) {
          await recordChild(cwd, { conversationId: child.id, subagent: chosen.name, judging: chosen.tools.includes("verdict") });
        }
      }
      await api.details({ conversationId: child.id, subagent: chosen.name }, context);

      const handle = await api.conversation(child.id, context);
      if (handle === undefined) {
        return { output: [{ type: "text", text: `The ${chosen.name} child could not be opened.` }], isError: true };
      }
      // A fixed request id per child: a rerun after a crash reattaches to the submission instead of sending it twice.
      const request = { type: "input" as const, content: taskInputFor(args), requestId: `delegate:${child.id}` };
      const settled = await (await handle.submit(request, context)).wait(context);

      const text = settledText(settled);
      const missingNote =
        missing.length === 0 ? "" : `\n\n(this Executor has no installed tool named ${missing.join(", ")}; check the role file's \`tools:\`)`;
      const calledVerdict = deps.judging?.has(chosen.name) === true && settledCalledVerdict(settled);
      return {
        output: [{ type: "text", text: (text === "" ? `${chosen.name} finished without an answer.` : text) + missingNote }],
        structuredOutput: { conversationId: child.id, subagent: chosen.name, text, calledVerdict, ...(missing.length === 0 ? {} : { missingTools: missing }) },
      };
    },
  });
}

// The rows a settled submission reports: a `done` answer, or the reason it did not answer. Kept narrow because the
// settled value's shape is the harness's, and a status this code does not recognise must not throw.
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

// A child judged rather than built when it called `verdict`. The tool reports it on its own result entry; the ledger is
// written by the verdict tool itself, so this is only what the coordinator reads back.
function settledCalledVerdict(settled: unknown): boolean {
  const value = settled as { calledVerdict?: boolean; tools?: readonly string[] };
  if (typeof value.calledVerdict === "boolean") return value.calledVerdict;
  return Array.isArray(value.tools) && value.tools.includes("verdict");
}
