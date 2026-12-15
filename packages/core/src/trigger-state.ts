import { threadKey, type ReplyTarget, type ThreadKey, type Trigger } from "@pivot/extension-api";
import type { ReplyState, TriggerState } from "./docs.ts";

function replyOf(state: ReplyState): ReplyTarget {
  return {
    messageId: state.messageId,
    ...(state.entryId === undefined ? {} : { entryId: state.entryId }),
    ...(state.author === null ? {} : { author: state.author.name === null ? { id: state.author.id } : { id: state.author.id, name: state.author.name } }),
    ...(state.text === null ? {} : { text: state.text }),
    ...(state.fromPivot ? { fromPivot: true } : {}),
  };
}

export function triggerFromState(state: Readonly<TriggerState>): Trigger {
  return {
    source: { entry: state.source.entry },
    triggerId: state.triggerId,
    threadKeys: state.threadKeys.map(threadKey) as [ThreadKey, ...ThreadKey[]],
    author: state.author.name === null ? { id: state.author.id } : { id: state.author.id, name: state.author.name },
    text: state.text,
    addressed: state.addressed,
    receivedAt: state.receivedAt,
    ...(state.mayStart === undefined ? {} : { mayStart: state.mayStart }),
    ...(state.replyTo === undefined ? {} : { replyTo: replyOf(state.replyTo) }),
    // The refs alone: the bytes are the attachment family's, so a Trigger read back from its record names them and
    // never holds them.
    ...(state.images === undefined || state.images.length === 0 ? {} : { images: state.images.map((image) => ({ ...image })) }),
    raw: state.raw,
  };
}
