// Taking a waiting message back from the page: the × on a row cancels it, the pencil puts it back in the composer to edit
// and send again. Both ask the core first, because only the core can stop a message from running; a message the
// conversation already placed stays where it is, and the answer says why.

import { message as messageOf, type Context } from "./context.ts";
import { announce } from "./connection.ts";
import { conversationIn } from "./selectors.ts";
import { draftKey } from "./saved.ts";
import { encodedSize } from "./attachments.ts";
import { imageLabel, IMAGES_MAX, MESSAGE_MAX_BASE64, nextLabel } from "../attachments.ts";
import type { PendingInput, View } from "../types.ts";
import { viewKey } from "../store.ts";

/** What the core said about one message: it will never run, a run already read it, its run finished, or nothing waited. */
type WithdrawAnswer = "withdrawn" | "placed" | "settled" | "unknown";

/** The conversation a row waits in, as the core names it: Main, or the Ticket whose Executor holds it. */
function targetOf(view: View): { readonly ticketId?: string } {
  return view.kind === "ticket" ? { ticketId: view.id } : {};
}

async function withdrawRow(ctx: Context, destination: View, id: string): Promise<{ answer: WithdrawAnswer | "error"; row?: PendingInput; reason?: string }> {
  const conversation = conversationIn(ctx.state, destination);
  const row = (conversation.pending ?? []).find((each) => each.id === id);
  if (row === undefined) return { answer: "unknown" };
  try {
    const answer = await ctx.client.post<{ result?: WithdrawAnswer } | undefined>("/api/withdraw", { ...targetOf(destination), clientMessageId: id });
    const result = answer?.result;
    if (result === "withdrawn") {
      // The message will never run, so nothing else will take this row: it goes now, and only it.
      const left = (conversation.pending ?? []).filter((each) => each.id !== id);
      if (left.length === 0) delete conversation.pending;
      else conversation.pending = left;
      ctx.store.emit("conversation", viewKey(destination));
      return { answer: "withdrawn", row };
    }
    // `placed`, `settled`, `unknown`: the message is not ours to take back. The row stays until the conversation shows what
    // became of it, and the person is told which of the three it was.
    return { answer: result ?? "unknown", row };
  } catch (error) {
    return { answer: "error", row, reason: messageOf(error) };
  }
}

const WHY: Record<Exclude<WithdrawAnswer, "withdrawn"> | "error", string> = {
  placed: "이미 실행 중인 턴이 읽어서 취소할 수 없습니다",
  settled: "이미 처리가 끝난 메시지입니다",
  unknown: "기다리는 메시지를 찾지 못했습니다 (이미 처리되었을 수 있습니다)",
  error: "취소하지 못했습니다",
};

/** Cancel or recall one waiting message after confirmation from the core. */
export function pendingActions(ctx: Context) {
  const { state, store } = ctx;
  const busy = new Set<string>();
  async function take(destination: View, id: string) {
    if (busy.has(id)) return undefined;
    busy.add(id);
    try {
      return await withdrawRow(ctx, destination, id);
    } finally {
      busy.delete(id);
    }
  }
  return {
    /** The ×: the core withdraws the message, and only a withdrawal takes the row away. */
    async cancelPending(destination: View, id: string): Promise<boolean> {
      const outcome = await take(destination, id);
      if (!outcome) return false;
      if (outcome.answer === "withdrawn") {
        announce(ctx, "대기 중인 메시지를 취소했습니다");
        return true;
      }
      announce(ctx, outcome.answer === "error" ? `${WHY.error}: ${outcome.reason ?? ""}` : WHY[outcome.answer]);
      return false;
    },
    /**
     * The pencil: withdraw the message and put it back in the composer to edit. The draft that was already there stays, with
     * the recalled message after it, and the composer's attachments are untouched. A message the conversation already placed
     * stays waiting and is not typed twice.
     */
    async editPending(destination: View, id: string, composer = destination): Promise<boolean> {
      const key = viewKey(composer);
      const row = conversationIn(state, destination).pending?.find((item) => item.id === id);
      const kept = state.attachments.get(key) ?? [];
      const reserved = ctx.recalling.get(key) ?? { count: 0, bytes: 0 };
      const count = row?.images?.length ?? 0;
      const bytes = encodedSize(row?.images ?? []);
      if (count + reserved.count + kept.length > IMAGES_MAX || bytes + reserved.bytes + encodedSize(kept) > MESSAGE_MAX_BASE64) {
        announce(ctx, "이미지 개수나 용량을 초과합니다. 초안의 이미지를 먼저 정리해 주세요");
        return false;
      }
      reserved.count += count;
      reserved.bytes += bytes;
      ctx.recalling.set(key, reserved);
      let outcome: Awaited<ReturnType<typeof take>>;
      try {
        outcome = await take(destination, id);
      } finally {
        reserved.count -= count;
        reserved.bytes -= bytes;
        if (!reserved.count) ctx.recalling.delete(key);
      }
      if (!outcome) return false;
      if (outcome.answer !== "withdrawn") {
        announce(ctx, outcome.answer === "error" ? `${WHY.error}: ${outcome.reason ?? ""}` : WHY[outcome.answer]);
        return false;
      }
      if (!outcome.row) return false;
      const existing = ctx.storage.getItem(draftKey(composer)) ?? "";
      let recalled = outcome.row.text;
      if (outcome.row.images?.length) {
        const kept = state.attachments.get(key) ?? [];
        const first = nextLabel(kept, existing);
        const labels = new Map(outcome.row.images.map((image, i) => [image.label, first + i]));
        recalled = recalled.replace(/\[Image #(\d+)\]/g, (_token, n) => imageLabel(labels.get(Number(n)) ?? Number(n)));
        state.attachments.set(key, [...kept, ...outcome.row.images.map((image, i) => ({ ...image, label: first + i }))]);
        store.emit("composer", key);
      }
      const merged = existing === "" ? recalled : `${existing}\n${recalled}`;
      if (merged === "") ctx.storage.removeItem(draftKey(composer));
      else ctx.storage.setItem(draftKey(composer), merged);
      // The composer reloads its draft on this topic and takes the focus, so the person edits what they just recalled.
      store.emit("compose", key);
      announce(ctx, "대기 중인 메시지를 입력창으로 가져왔습니다");
      return true;
    },
  };
}
