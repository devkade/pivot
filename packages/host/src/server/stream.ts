import type { BlockEvent } from "@pivot/extension-api";
import type { ConversationActivity, ConsoleCore, ConversationEntry, ConversationRef, EntryWatch, PartialAnswer } from "@pivot/core";

// One core watch per open stream. The console's Hub ref-counted one subscription per conversation to share one Unix
// socket; in process there is nothing to share, so the server opens a watch per stream and bounds how many (maxStreams).

// Entries a single frame carries, so one socket frame or one SSE event stays small.
const BATCH = 10;

interface StreamSink {
  entries(entries: readonly ConversationEntry[]): void;
  partial(partial: PartialAnswer | undefined): void;
  block(event: BlockEvent): void;
  activity?(activity: ConversationActivity | undefined): void;
  end(reason?: string): void;
}

export interface OpenStream {
  // Called once, after the shell told the client the stream is open: updates may flow from here.
  start(sink: StreamSink): void;
  stop(): Promise<void>;
}

/** What a stream carries for the answer being written: a page that understands blocks asks for those, an older one for snapshots. */
type StreamFrames = "partial" | "blocks";

type PendingFrame =
  | { readonly kind: "entries"; readonly entries: readonly ConversationEntry[] }
  | { readonly kind: "partial"; readonly partial: PartialAnswer | undefined }
  | { readonly kind: "block"; readonly event: BlockEvent }
  | { readonly kind: "activity"; readonly activity: ConversationActivity | undefined };

/** Opens the watch now, so a conversation that does not exist fails here (`unknown_ticket`), before any framing. */
export async function openStream(core: ConsoleCore, conversation: ConversationRef, after: string | undefined, frames: StreamFrames = "partial"): Promise<OpenStream> {
  const pending: PendingFrame[] = [];
  let sink: StreamSink | undefined;
  const send = (entries: readonly ConversationEntry[]): void => {
    for (let at = 0; at < entries.length; at += BATCH) sink?.entries(entries.slice(at, at + BATCH));
  };
  const watch: EntryWatch = await core.watchEntries(
    { conversation, ...(after === undefined ? {} : { after }) },
    (entries) => {
      if (sink === undefined) pending.push({ kind: "entries", entries: [...entries] });
      else send(entries);
    },
    frames === "partial"
      ? (partial) => {
          if (sink === undefined) pending.push({ kind: "partial", partial });
          else sink.partial(partial);
        }
      : undefined,
    frames === "blocks"
      ? (events) => {
          if (sink === undefined) for (const event of events) pending.push({ kind: "block", event });
          else for (const event of events) sink.block(event);
        }
      : undefined,
    (activity) => {
      if (sink === undefined) pending.push({ kind: "activity", activity });
      else sink.activity?.(activity);
    },
  );
  return {
    start(opened) {
      sink = opened;
      for (const frame of pending.splice(0)) {
        if (frame.kind === "entries") send(frame.entries);
        else if (frame.kind === "partial") opened.partial(frame.partial);
        else if (frame.kind === "activity") opened.activity?.(frame.activity);
        else opened.block(frame.event);
      }
      void watch.closed.then(() => opened.end("closed"));
    },
    stop: () => watch.stop(),
  };
}
