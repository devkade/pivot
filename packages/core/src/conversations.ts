// Resolving a `ConversationRef` to the conversation it names. The entries reader, the agent settings and the reads all
// resolve it the same way: "main" is the Main Session, a Ticket is the Executor conversation of its newest period.
import type { Conversation, ConversationId } from "@earendil-works/pi-durable";
import type { ConversationRef } from "./api.ts";
import { CTX } from "./ctx.ts";
import { CoreError } from "./errors.ts";
import type { Runtime } from "./runtime-context.ts";
import { findTicketIn, laneIn } from "./ticket-lookup.ts";

// Only what resolving a reference needs: the offline status reader has a Harness but no Main conversation.
type ConversationRuntime = Pick<Runtime, "harness" | "root">;

// `where` names the caller in the refusal, so a console call and a read are told apart by the message.
export function validConversationRef(ref: unknown, where: string): ConversationRef {
  if (ref === "main") return ref;
  if (typeof ref === "object" && ref !== null && typeof (ref as { ticketId?: unknown }).ticketId === "string" && (ref as { ticketId: string }).ticketId.length > 0) {
    return { ticketId: (ref as { ticketId: string }).ticketId };
  }
  throw new CoreError("invalid_input", `${where}: conversation must be "main" or {ticketId}`);
}

// undefined: the Ticket's Executor conversation does not exist (yet).
export async function conversationOf(rt: ConversationRuntime, ref: ConversationRef, where: string): Promise<Conversation | undefined> {
  if (ref === "main") return rt.root;
  const lane = await rt.harness.commit(async (tx) => {
    const record = await findTicketIn(tx, ref.ticketId);
    if (!record) return "unknown" as const;
    return laneIn(tx, record);
  }, CTX);
  if (lane === "unknown") throw new CoreError("unknown_ticket", `${where}: no Ticket ${ref.ticketId}`);
  if (lane === null) return undefined;
  return rt.harness.conversation(lane as ConversationId, CTX);
}
