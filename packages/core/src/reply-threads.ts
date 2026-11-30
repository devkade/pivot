import type { Tx } from "@earendil-works/pi-durable";

// How many of Main's newest entries a reply looks back over for the cards it answers: one turn's cards, not the
// conversation.
const CARD_ENTRIES = 40;

// The threads Main may answer in when the newest card it was handed is a Report or a fault note rather than a person's
// message, read from those cards exactly as Main read them: a Report names the Ticket's threads on its `threads:` line
// (and the thread the person last wrote in, for a Report that answers it), a fault note names its thread on its first line.
// A person's message (any Trigger card, a Watchdog notice included) newer than every such card leaves the choice open:
// `undefined`. The rule used to be prompt text alone (60ec146) and Main still posted results in the channel the request
// came from, so the tool now holds it.
export async function cardThreadsOf(tx: Tx, conversationId: Parameters<Tx["latestEntryId"]>[0]): Promise<ReadonlySet<string> | undefined> {
  const page = await tx.scanEntries({ conversationId, order: "descending" }, CARD_ENTRIES);
  const allowed = new Set<string>();
  let cards = 0;
  for (const entry of page.items) {
    // A person's message, the hand-over notice of one, or a finished shell job: a newer input that may be answered anywhere.
    if (entry.kind === "pivot.trigger" || entry.kind === "pivot.user-input" || entry.kind === "pivot.job") break;
    if (entry.kind !== "pivot.report" && entry.kind !== "pivot.fault") continue;
    cards += 1;
    for (const message of entry.model ?? []) {
      const content = message.content as string | readonly { type: string; text?: string }[];
      const body = typeof content === "string" ? content : content.flatMap((part) => (part.type === "text" ? [part.text ?? ""] : [])).join("");
      const first = /reply in thread (\S+)/.exec(body.split("\n")[0] ?? "")?.[1];
      if (first !== undefined) allowed.add(first);
      const line = /^threads: (.*)$/m.exec(body)?.[1];
      if (line === undefined) continue;
      for (const part of line.split("; ")) {
        const keys = /^(?:start|attached|latest message from) (.*)$/.exec(part)?.[1];
        for (const key of keys?.split(", ") ?? []) allowed.add(key);
      }
    }
  }
  return cards === 0 ? undefined : allowed;
}

// What create_ticket answers. The line that tells Main what to do next rides the tool result, where the model reads it at
// the moment it acts, as the trigger card's own `answer:` line does: nothing has been posted in that thread, and Main's
// reply is what the person sees. A rule of prompt text alone is not something to rely on (`.scratch/delivery/issues/04`).
export function createdText(shown: string, created: boolean, thread: string, title: string): string {
  const line = `ticket ${shown} ${created ? "created" : "already existed"}; its thread is ${thread}; title ${JSON.stringify(title)}`;
  return `${line}\nnext: nothing has been posted in ${thread} yet. Reply there now, in the person's language, with one short line naming the work by its title and saying you have started it. Do not wait for the executor; a silent thread is the failure this line prevents.`;
}

// The refusal of a reply outside the threads the Report being answered names; `undefined` lets it through.
export function wrongThread(allowed: ReadonlySet<string> | undefined, thread: string): string | undefined {
  if (allowed === undefined || allowed.size === 0 || allowed.has(thread)) return undefined;
  return `wrong_thread: you are answering a report, and ${thread} is not one of its ticket's threads; reply in ${[...allowed].join(" or ")}. Nothing was sent.`;
}
