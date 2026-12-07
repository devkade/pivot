import type { ConsoleCore, ConversationEntry, ConversationRef, EntryWatch, PartialAnswer } from "@pivot/core";

// One core watch per open stream. The console's Hub ref-counted one subscription per conversation to share one Unix
// socket; in process there is nothing to share, so the server opens a watch per stream and bounds how many (maxStreams).

// Entries a single frame carries, so one socket frame or one SSE event stays small.
const BATCH = 10;

interface StreamSink {
  entries(entries: readonly ConversationEntry[]): void;
  partial(partial: PartialAnswer | undefined): void;
  end(reason?: string): void;
}

export interface OpenStream {
  // Called once, after the shell told the client the stream is open: updates may flow from here.
  start(sink: StreamSink): void;
  stop(): Promise<void>;
}

type PendingFrame = { readonly kind: "entries"; readonly entries: readonly ConversationEntry[] } | { readonly kind: "partial"; readonly partial: PartialAnswer | undefined };

/** Opens the watch now, so a conversation that does not exist fails here (`unknown_ticket`), before any framing. */
export async function openStream(core: ConsoleCore, conversation: ConversationRef, after: string | undefined): Promise<OpenStream> {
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
    (partial) => {
      if (sink === undefined) pending.push({ kind: "partial", partial });
      else sink.partial(partial);
    },
  );
  return {
    start(opened) {
      sink = opened;
      for (const frame of pending.splice(0)) {
        if (frame.kind === "entries") send(frame.entries);
        else opened.partial(frame.partial);
      }
      void watch.closed.then(() => opened.end("closed"));
    },
    stop: () => watch.stop(),
  };
}
