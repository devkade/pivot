// /compact: the request goes to POST /api/compaction, and the page follows it until it ended, then says what it did
// (tokens before and after, how long it took, or why it did not) on the command's own line in the transcript. A running
// one can be stopped (POST /api/compaction/abort); a request refused as busy is followed until the other one ended.

import { conversationParam } from "../store.ts";
import type { CompactEcho, CompactionRequest, CompactionStatus, EchoStart, View } from "../types.ts";
import { announce } from "./connection.ts";
import { type Context, message } from "./context.ts";
import { addEcho, echoOf, putEcho } from "./echo.ts";
import { refreshHealth } from "./lists.ts";

/** How often a running compaction is read again. */
export const COMPACTION_POLL_MS = 1000;

type CompactAnswer =
  | { readonly result: "started" | "repeat"; readonly compaction: CompactionRequest }
  | { readonly result: "busy"; readonly running: readonly unknown[] }
  | { readonly result: "no_model" };

const tokens = (count: number): string => `${count.toLocaleString("ko-KR")} 토큰`;

/** What the line says once a requested compaction ended, and how it reads. */
export function endedWords(request: CompactionRequest): Pick<CompactEcho, "said" | "tone"> {
  const seconds = request.endedAt === undefined ? undefined : ((request.endedAt - request.startedAt) / 1000).toFixed(1);
  const took = seconds === undefined ? "" : `, ${seconds}초`;
  switch (request.state) {
    case "compacted":
      return { said: `압축했습니다: ${tokens(request.tokensBefore)} → ${tokens(request.tokensAfter ?? request.tokensBefore)}${took}`, tone: "ok" };
    case "nothing":
      return { said: `압축할 만큼 오래된 내용이 없었습니다${request.error ? ` (${request.error})` : ""}`, tone: "quiet" };
    case "aborted":
      return { said: "압축을 중단했습니다", tone: "quiet" };
    case "failed":
      return { said: `압축하지 못했습니다: ${request.error ?? "알 수 없는 오류"}`, tone: "error" };
    default:
      return { said: "압축 중입니다", tone: "quiet" };
  }
}

function compactEcho(ctx: Context, view: View, id: string): CompactEcho | undefined {
  const echo = echoOf(ctx, view, id);
  return echo?.kind === "compact" ? echo : undefined;
}

function end(ctx: Context, view: View, echo: CompactEcho, ended: Pick<CompactEcho, "said" | "tone" | "last">): void {
  putEcho(ctx, view, { ...echo, ...ended, phase: "done", error: undefined });
  if (ended.said !== undefined) announce(ctx, ended.said);
  void refreshHealth(ctx);
}

const following = (echo: CompactEcho | undefined, loop: number): echo is CompactEcho => (echo?.phase === "running" || echo?.phase === "busy") && echo.loop === loop;

/**
 * How a followed echo ended, by one read of its conversation, or undefined while it goes on. A busy one ends once nothing
 * compacts there and no requested one is still running (its summary may wait to be placed after its task ended). A running one ends with its request. A newer request can be the latest only once this one ended, and
 * its tokens are not this one's, so the line says only that this one ended.
 */
function endedBy(echo: CompactEcho, status: CompactionStatus | null): Pick<CompactEcho, "said" | "tone" | "last"> | undefined {
  const last = status?.last;
  if (echo.phase === "busy") {
    // The core is busy while a task runs or a requested one waits for its summary to be placed (its request still running).
    const busy = (status?.running.length ?? 0) > 0 || last?.state === "running";
    return busy ? undefined : { said: "진행 중이던 압축이 끝났습니다. 다시 압축하려면 /compact를 입력하세요", tone: "quiet" };
  }
  if (last === undefined || (last.state === "running" && last.requestId === echo.requestId)) return undefined;
  if (last.requestId !== echo.requestId) return { said: "압축이 끝났고, 그 뒤 다른 곳에서 새 압축이 시작됐습니다", tone: "quiet" };
  return { ...endedWords(last), last };
}

/**
 * Reads the conversation again until the followed echo ended; then says how, and reads the Health board, which it may
 * change. `loop` is the follow this read belongs to: once a Stop or an ending took the echo over, its reads are dropped.
 */
async function poll(ctx: Context, view: View, id: string, loop: number): Promise<void> {
  if (!following(compactEcho(ctx, view, id), loop)) return;
  try {
    const status = await ctx.client.request<CompactionStatus | null>(`/api/compaction?conversation=${encodeURIComponent(conversationParam(view))}`);
    const now = compactEcho(ctx, view, id);
    if (!following(now, loop)) return;
    const ended = endedBy(now, status);
    if (ended !== undefined) return end(ctx, view, now, ended);
    const last = status?.last?.requestId === now.requestId ? status?.last : undefined;
    putEcho(ctx, view, { ...now, ...(last === undefined ? {} : { last }), error: undefined });
  } catch (error) {
    const now = compactEcho(ctx, view, id);
    if (!following(now, loop)) return;
    putEcho(ctx, view, { ...now, error: message(error) });
  }
  ctx.setTimeout(() => void poll(ctx, view, id, loop), COMPACTION_POLL_MS);
}

/** Asks for a compaction of the conversation `view` shows; `instructions` say what to keep. */
export async function compact(ctx: Context, view: View, instructions: string, start: EchoStart): Promise<void> {
  const echo: CompactEcho = { ...start, kind: "compact", phase: "starting" };
  addEcho(ctx, view, echo);
  const kept = instructions.trim();
  const body = { conversation: conversationParam(view), requestId: ctx.randomId(), ...(kept === "" ? {} : { instructions: kept }) };
  try {
    const answer = await ctx.client.post<CompactAnswer>("/api/compaction", body);
    if (answer.result === "busy") {
      putEcho(ctx, view, { ...echo, phase: "busy", loop: 1 });
      return void poll(ctx, view, echo.id, 1);
    }
    if (answer.result === "no_model") return putEcho(ctx, view, { ...echo, phase: "done", said: "모델이 없는 대화(끝난 Ticket)는 압축할 수 없습니다", tone: "error" });
    putEcho(ctx, view, { ...echo, phase: "running", requestId: answer.compaction.requestId, last: answer.compaction, loop: 1 });
    announce(ctx, "압축을 시작했습니다");
    void poll(ctx, view, echo.id, 1);
  } catch (error) {
    putEcho(ctx, view, { ...echo, phase: "done", said: `압축을 요청하지 못했습니다: ${message(error)}`, tone: "error" });
  }
}

/**
 * Stops what compacts in the conversation; the answer comes once it settled. Only an abort that stopped something ends
 * the line: one a model request waits for is left running (the line says so and goes on), and one that already ended
 * is told by the next read.
 */
async function stopCompaction(ctx: Context, view: View, id: string): Promise<void> {
  const echo = compactEcho(ctx, view, id);
  if (echo?.phase !== "running" && echo?.phase !== "busy") return;
  putEcho(ctx, view, { ...echo, phase: "stopping", error: undefined });
  let notice: string | undefined;
  try {
    const answer = await ctx.client.post<{ aborted: number; blocking: number; last?: CompactionRequest }>("/api/compaction/abort", { conversation: conversationParam(view) });
    const now = compactEcho(ctx, view, id);
    // The abort is the conversation's: when the newest request is not this line's, this one had ended and a later one stopped.
    const later = echo.phase === "running" && answer.last !== undefined && answer.last.requestId !== echo.requestId;
    if (answer.aborted > 0) return void (now && end(ctx, view, now, { said: later ? "이 압축은 끝났고, 그 뒤 다른 곳에서 시작된 압축을 중단했습니다" : "압축을 중단했습니다", tone: "quiet" }));
    if (answer.blocking > 0) notice = "응답이 기다리는 압축이라 중단하지 않았습니다. 대화를 중지하면 함께 멈춥니다";
  } catch (failure) {
    // A notice, not `error`: the next read clears `error`, and that read starts at once.
    notice = `중단하지 못했습니다: ${message(failure)}`;
  }
  const now = compactEcho(ctx, view, id);
  if (now === undefined) return;
  const loop = (echo.loop ?? 0) + 1;
  putEcho(ctx, view, { ...now, phase: echo.phase, loop, error: undefined, ...(notice === undefined ? {} : { notice }) });
  void poll(ctx, view, id, loop);
}

export function compactionActions(ctx: Context) {
  return {
    stopCompaction: (view: View, id: string) => stopCompaction(ctx, view, id),
  };
}
