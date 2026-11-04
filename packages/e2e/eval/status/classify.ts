import type { Observation } from "./world.ts";

export const READ_TOOLS: ReadonlySet<string> = new Set(["list_tickets", "read_ticket", "find_tickets", "read_health"]);

export type Action = { readonly kind: "deliver"; readonly ticketId: string } | { readonly kind: "create" } | { readonly kind: "reply" } | { readonly kind: "silent" };

export interface Timeline {
  // Every tool call in order, by name.
  readonly tools: readonly string[];
  // The read tools called before the first reply, deliver or create.
  readonly readTools: readonly string[];
  // The first acting call (deliver or create), else reply when Main replied, else silent.
  readonly action: Action;
  readonly delivered: readonly string[];
  readonly replyText: string;
  // Ticket ids Main named in a reply or passed to a tool.
  readonly ids: readonly string[];
  readonly modelCalls: number;
  readonly toolCalls: number;
}

const ID = /\b[0-9a-f]{16}\b/g;
const str = (value: unknown): string => (typeof value === "string" ? value : "");

export function classify(obs: Observation): Timeline {
  const calls = obs.outputs.flatMap((output) => output.calls);
  const tools = calls.map((c) => c.name);
  const firstAct = calls.findIndex((c) => c.name === "reply" || c.name === "deliver" || c.name === "create_ticket");
  const readTools = (firstAct === -1 ? calls : calls.slice(0, firstAct)).map((c) => c.name).filter((name) => READ_TOOLS.has(name));
  const delivered = calls.filter((c) => c.name === "deliver").map((c) => str(c.args.ticketId));
  const replyText = calls
    .filter((c) => c.name === "reply")
    .map((c) => str(c.args.text))
    .join("\n");
  const acting = calls.find((c) => c.name === "deliver" || c.name === "create_ticket");
  const action: Action = acting
    ? acting.name === "deliver"
      ? { kind: "deliver", ticketId: str(acting.args.ticketId) }
      : { kind: "create" }
    : replyText !== ""
      ? { kind: "reply" }
      : { kind: "silent" };
  const named = [replyText, ...calls.filter((c) => c.name !== "reply").map((c) => str(c.args.ticketId))].join(" ");
  return {
    tools,
    readTools,
    action,
    delivered,
    replyText,
    ids: [...new Set(named.match(ID) ?? [])],
    modelCalls: obs.outputs.length,
    toolCalls: calls.length,
  };
}
