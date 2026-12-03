// Compacting one conversation on a person's request: the confirmation reads the conversation's size first, the request
// goes to POST /api/compaction, and the page follows it until it ended, then says what it did (tokens before and after,
// how long it took, or why it did not). A running one can be stopped (POST /api/compaction/abort).

import { conversationParam, viewKey } from "../store.ts";
import type { CompactionRequest, CompactionStatus, CompactionUi, View } from "../types.ts";
import { announce } from "./connection.ts";
import { type Context, message } from "./context.ts";
import { refreshHealth } from "./lists.ts";

/** How often a running compaction is read again. */
export const COMPACTION_POLL_MS = 1000;

type CompactAnswer =
  | { readonly result: "started" | "repeat"; readonly compaction: CompactionRequest }
  | { readonly result: "busy"; readonly running: readonly unknown[] }
  | { readonly result: "no_model" };

const tokens = (count: number): string => `${count.toLocaleString("ko-KR")} 토큰`;

/** What the status line says once a requested compaction ended. */
export function endedWords(request: CompactionRequest): string {
  const seconds = request.endedAt === undefined ? undefined : ((request.endedAt - request.startedAt) / 1000).toFixed(1);
  const took = seconds === undefined ? "" : `, ${seconds}초`;
  switch (request.state) {
    case "compacted":
      return `압축했습니다: ${tokens(request.tokensBefore)} → ${tokens(request.tokensAfter ?? request.tokensBefore)}${took}`;
    case "nothing":
      return `압축할 만큼 오래된 내용이 없었습니다${request.error ? ` (${request.error})` : ""}`;
    case "aborted":
      return "압축을 중단했습니다";
    case "failed":
      return `압축하지 못했습니다: ${request.error ?? "알 수 없는 오류"}`;
    default:
      return "압축 중입니다";
  }
}

function put(ctx: Context, view: View, ui: CompactionUi | undefined): void {
  if (ui === undefined) ctx.state.compactions.delete(viewKey(view));
  else ctx.state.compactions.set(viewKey(view), ui);
  ctx.store.emit("compaction", viewKey(view));
}

const read = (ctx: Context, view: View) => ctx.client.request<CompactionStatus | null>(`/api/compaction?conversation=${encodeURIComponent(conversationParam(view))}`);

/** Opens the confirmation, and reads the size it names. */
async function askCompaction(ctx: Context, view: View): Promise<void> {
  put(ctx, view, { phase: "asking", status: undefined, error: undefined, said: undefined });
  try {
    const status = await read(ctx, view);
    put(ctx, view, { phase: "asking", status: status ?? undefined, error: status === null ? "이 Ticket의 대화가 아직 없습니다" : undefined, said: undefined });
  } catch (error) {
    put(ctx, view, { phase: "asking", status: undefined, error: message(error), said: undefined });
  }
}

/**
 * Reads the request again until it ended; then says how it ended and reads the Health board, which it may change.
 * Another client can start a newer request once the tracked one ended and before the next read; the latest then names
 * the newer one, so the page follows that one instead of waiting for an ID that will never be the latest again.
 */
async function poll(ctx: Context, view: View, requestId: string): Promise<void> {
  const ui = ctx.state.compactions.get(viewKey(view));
  if (ui?.phase !== "running") return;
  try {
    const status = await read(ctx, view);
    const last = status?.last;
    if (last !== undefined && last.requestId !== requestId) requestId = last.requestId;
    if (last !== undefined && last.state !== "running") {
      const said = endedWords(last);
      put(ctx, view, { phase: "done", status: status ?? undefined, error: undefined, said });
      announce(ctx, said);
      void refreshHealth(ctx);
      return;
    }
    put(ctx, view, { ...ui, status: status ?? undefined, error: undefined });
  } catch (error) {
    put(ctx, view, { ...ui, error: message(error) });
  }
  ctx.setTimeout(() => void poll(ctx, view, requestId), COMPACTION_POLL_MS);
}

/** Asks for the compaction the confirmation named; `instructions` say what to keep. */
async function compactNow(ctx: Context, view: View, instructions: string): Promise<void> {
  const ui = ctx.state.compactions.get(viewKey(view));
  const kept = instructions.trim();
  const body = { conversation: conversationParam(view), requestId: ctx.randomId(), ...(kept === "" ? {} : { instructions: kept }) };
  try {
    const answer = await ctx.client.post<CompactAnswer>("/api/compaction", body);
    if (answer.result === "busy") return put(ctx, view, { phase: "asking", status: ui?.status, error: "이미 압축이 진행 중입니다", said: undefined });
    if (answer.result === "no_model") return put(ctx, view, { phase: "asking", status: ui?.status, error: "모델이 없는 대화(끝난 Ticket)는 압축할 수 없습니다", said: undefined });
    put(ctx, view, { phase: "running", status: { ...(ui?.status ?? { tokens: answer.compaction.tokensBefore, running: [] }), last: answer.compaction }, error: undefined, said: undefined });
    announce(ctx, "압축을 시작했습니다");
    void poll(ctx, view, answer.compaction.requestId);
  } catch (error) {
    put(ctx, view, { phase: "asking", status: ui?.status, error: message(error), said: undefined });
  }
}

/** Stops what runs in the conversation; the answer comes once it settled, so the line says how it ended. */
async function stopCompaction(ctx: Context, view: View): Promise<void> {
  try {
    const answer = await ctx.client.post<{ aborted: number; blocking: number; last?: CompactionRequest }>("/api/compaction/abort", { conversation: conversationParam(view) });
    const said = answer.blocking > 0 && answer.aborted === 0 ? "응답이 기다리는 압축이라 중단하지 않았습니다. 대화를 중지하면 함께 멈춥니다" : answer.aborted > 0 ? "압축을 중단했습니다" : "진행 중인 압축이 없습니다";
    put(ctx, view, { phase: "done", status: undefined, error: undefined, said });
    announce(ctx, said);
    void refreshHealth(ctx);
  } catch (error) {
    const ui = ctx.state.compactions.get(viewKey(view));
    if (ui !== undefined) put(ctx, view, { ...ui, error: message(error) });
  }
}

export function compactionActions(ctx: Context) {
  return {
    askCompaction: (view: View) => askCompaction(ctx, view),
    compactNow: (view: View, instructions: string) => compactNow(ctx, view, instructions),
    stopCompaction: (view: View) => stopCompaction(ctx, view),
    closeCompaction: (view: View) => put(ctx, view, undefined),
  };
}
