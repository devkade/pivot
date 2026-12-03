import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import type { ConversationId, Cursor, EntryRecord, ToolExecutionApi, ToolExecutionResult, ToolRegistration, Wrap } from "@earendil-works/pi-durable";
import { defineTool } from "@earendil-works/pi-durable";
import { obj, opt, str, type Static } from "@earendil-works/pi-schema";

export const CHECK_TOOL = "check";
export const GATED_TOOL = "report";
// allow-comment: the key a registered check's record sits under in its tool result's details, which is where the gate reads it back
export const CHECK_KEY = "pivotCheck";
// allow-comment: one run of a check may take as long as a default Executor command
export const CHECK_SECONDS = 600;
// allow-comment: enough of a failing check's output for the Executor to see why, without flooding its context
const OUTPUT_TAIL = 2000;

export type CheckRecord = {
  readonly id: string;
  readonly file: string;
  readonly command: string;
  readonly interpretation?: string;
  readonly sha256: string;
  readonly exitBefore: number;
};

export interface CheckRun {
  readonly exitCode: number;
  readonly output: string;
}

// allow-comment: the two effects a check needs, so a test can stand in for the shell and the file system
export interface CheckEffects {
  run(command: string, api: ToolExecutionApi, context: Context): Promise<CheckRun>;
  hash(path: string): Promise<string | undefined>;
}

export const checkParameters = obj({
  file: str({ minLength: 1, description: "The check's file (a test or a script), relative to your working directory or absolute. Write it before you register." }),
  command: str({ minLength: 1, description: "The command that runs the check: exit 0 means the work is right. It must fail now, before you change anything." }),
  interpretation: opt(str({ description: "When the request can be read more than one way: which reading this check encodes. Register one check per reading." })),
});
export type CheckArgs = Static<typeof checkParameters>;

const PAGE = 200;

async function entriesOf(api: ToolExecutionApi, conversationId: ConversationId, context: Context): Promise<EntryRecord[]> {
  const all: EntryRecord[] = [];
  let cursor: Cursor | undefined;
  for (;;) {
    const page = await api.commit((tx) => tx.scanEntries({ conversationId, order: "ascending" }, PAGE, cursor), context);
    all.push(...page.items);
    if (page.next === undefined || page.items.length === 0) return all;
    cursor = page.next;
  }
}

// allow-comment: the gate's state is the transcript itself, so a crash or a reopen reads the same registered checks back
export function registeredChecks(entries: readonly EntryRecord[]): CheckRecord[] {
  const checks: CheckRecord[] = [];
  for (const entry of entries) {
    if (entry.kind !== "pi.tool-result") continue;
    for (const message of entry.model ?? []) {
      if (message.role !== "toolResult" || message.toolName !== CHECK_TOOL || message.isError === true) continue;
      const details = message.details as Record<string, unknown> | undefined;
      const record = details?.[CHECK_KEY] as CheckRecord | undefined;
      if (record !== undefined && typeof record.command === "string") checks.push(record);
    }
  }
  return checks;
}

const tail = (text: string): string => (text.length <= OUTPUT_TAIL ? text : `…${text.slice(-OUTPUT_TAIL)}`);

function resolveIn(cwd: string | undefined, file: string): string {
  return isAbsolute(file) || cwd === undefined ? file : join(cwd, file);
}

export const nodeEffects: CheckEffects = {
  async run(command, api, context) {
    const result = await api.executeTool("bash", { command, timeout: CHECK_SECONDS }, context);
    const structured = result.structuredOutput;
    const fields = typeof structured === "object" && structured !== null && !Array.isArray(structured) ? structured : {};
    const exitCode = typeof fields.exitCode === "number" ? fields.exitCode : result.isError ? 1 : 0;
    return { exitCode, output: typeof fields.output === "string" ? fields.output : typeof structured === "string" ? structured : "" };
  },
  async hash(path) {
    try {
      return createHash("sha256").update(await readFile(path)).digest("hex");
    } catch {
      return undefined;
    }
  },
};

function text(value: string, isError = false): ToolExecutionResult {
  return { output: [{ type: "text", text: value }], ...(isError ? { isError: true } : {}) };
}

export function checkTool(effects: CheckEffects = nodeEffects): ToolRegistration {
  return defineTool({
    name: CHECK_TOOL,
    description:
      "Register a check before you change anything: a test or script file and the command that runs it. Pivot runs it now and accepts it only if it fails; a ready report is accepted only when a registered check passes. Register one check per reading of an ambiguous request.",
    parameters: checkParameters,
    async execute(args: CheckArgs, api, context) {
      const path = resolveIn(api.env?.cwd, args.file);
      const sha256 = await effects.hash(path);
      if (sha256 === undefined) return text(`check refused: ${args.file} does not exist. Write the check file first, then register it.`, true);
      const before = await effects.run(args.command, api, context);
      if (before.exitCode === 0) {
        return text(
          `check refused: \`${args.command}\` passes already (exit 0), so it cannot show that your change is what makes the work right. Write a check that fails on the work as it is now.\n${tail(before.output)}`,
          true,
        );
      }
      const id = `c${registeredChecks(await entriesOf(api, api.conversationId, context)).length + 1}`;
      const record: CheckRecord = { id, file: args.file, command: args.command, ...(args.interpretation === undefined ? {} : { interpretation: args.interpretation }), sha256, exitBefore: before.exitCode };
      return {
        output: [
          {
            type: "text",
            text: `check ${id} registered: \`${args.command}\` fails now (exit ${before.exitCode}), as it must. A ready report is accepted once a registered check passes. Changing ${args.file} after this is recorded in your report.\n${tail(before.output)}`,
          },
        ],
        details: { [CHECK_KEY]: record },
      };
    },
  }) as unknown as ToolRegistration;
}

export interface GateOutcome {
  readonly refusal?: string;
  readonly evidence?: string;
}

// allow-comment: one passing reading is enough; the report names which passed, which did not, and any check file changed since it was registered
export async function judge(checks: readonly CheckRecord[], cwd: string | undefined, effects: CheckEffects, api: ToolExecutionApi, context: Context): Promise<GateOutcome> {
  if (checks.length === 0) {
    return {
      refusal:
        "report ready refused: no check is registered. Register one with `check` (a test or script that fails on the work as it was and passes when it is right), then report again. If no check can be written, report blocked or failed and say why.",
    };
  }
  const passed: string[] = [];
  const failed: string[] = [];
  const changed: string[] = [];
  const outputs: string[] = [];
  for (const check of checks) {
    const run = await effects.run(check.command, api, context);
    const label = `${check.id}${check.interpretation === undefined ? "" : ` (${check.interpretation})`} \`${check.command}\``;
    if (run.exitCode === 0) passed.push(label);
    else {
      failed.push(label);
      outputs.push(`${check.id} (exit ${run.exitCode}):\n${tail(run.output)}`);
    }
    if ((await effects.hash(resolveIn(cwd, check.file))) !== check.sha256) changed.push(`${check.id} (${check.file})`);
  }
  if (passed.length === 0) {
    return { refusal: `report ready refused: no registered check passes yet. Fix the work until one does, then report again.\n${outputs.join("\n")}` };
  }
  const lines = [`[check gate] passed: ${passed.join("; ")}`];
  if (failed.length > 0) lines.push(`[check gate] failed: ${failed.join("; ")}`);
  if (changed.length > 0) lines.push(`[check gate] check file changed after registration: ${changed.join("; ")}`);
  return { evidence: lines.join("\n") };
}

function isReady(args: unknown): args is { state: string; evidence?: string } {
  return typeof args === "object" && args !== null && "state" in args && args.state === "ready";
}

export function checkGateWrap(effects: CheckEffects = nodeEffects): Wrap<ToolRegistration> {
  return {
    kind: "tool",
    tool: GATED_TOOL,
    wrap: (inner: ToolRegistration): ToolRegistration => ({
      ...inner,
      async execute(args: unknown, api: ToolExecutionApi, context: Context) {
        if (!isReady(args)) return inner.execute(args, api, context);
        const checks = registeredChecks(await entriesOf(api, api.conversationId, context));
        const outcome = await judge(checks, api.env?.cwd, effects, api, context);
        if (outcome.refusal !== undefined) return text(outcome.refusal, true);
        const evidence = [args.evidence, outcome.evidence].filter((part): part is string => typeof part === "string" && part !== "").join("\n");
        return inner.execute({ ...args, evidence }, api, context);
      },
    }),
  };
}
