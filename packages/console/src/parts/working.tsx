import { Fragment } from "react";
import { conversationsOf } from "../state/actions/selectors.ts";
import { useStore, useTick } from "../lib/hooks.ts";
import { viewKey } from "../state/store.ts";
import type { PendingInput, View, Working } from "../state/types.ts";

function words(working: Working): string {
  switch (working.kind) {
    case "sending": return "보내는 중…";
    case "model": return "생각 중";
    case "tool": return `도구 실행 중: ${working.name}`;
    case "waiting": return working.name === undefined ? "보냈습니다 · 응답 대기 중" : `대기 중: ${working.name}`;
    case "disconnected": return "연결 끊김 · 상태 확인 중";
    case "error": return `전송 실패: ${working.name}`;
  }
}

function Spinner() {
  return <span aria-hidden="true" className="working-spinner inline-block size-3 shrink-0 rounded-full border-2 border-current border-r-transparent motion-safe:animate-spin-fast" />;
}

/** What one waiting message is waiting for, in the person's own terms. */
function waitingWords(mode: PendingInput["mode"]): string {
  switch (mode) {
    case "queue": return "대기 중 · 지금 턴이 끝나면 처리";
    case "steer": return "대기 중 · 다음 도구 경계에서 반영";
    default: return "대기 중";
  }
}

/** The first line of what was sent, so two waiting messages are told apart without unfolding anything. */
function firstLine(text: string): string {
  const [line = ""] = text.split("\n");
  return line.length > 80 ? `${line.slice(0, 80)}…` : line;
}

/** The waiting rows of one conversation, oldest first: what each sent message is waiting for, and the start of its words. */
export function PendingLines({ pending }: { readonly pending: readonly PendingInput[] }) {
  return <>{pending.map((input) => <PendingLine key={input.id} input={input} />)}</>;
}

function PendingLine({ input }: { readonly input: PendingInput }) {
  return <div className="conv-pending flex items-center gap-2 py-1 font-mono text-xs text-mute" data-mode={input.mode ?? "unknown"}>
    <Spinner />
    <span className="pending-state shrink-0">{waitingWords(input.mode)}</span>
    <span className="pending-text min-w-0 truncate text-faint">{firstLine(input.text)}</span>
  </div>;
}

/** The conversation's own line for a session's work, and for each message of the person's it has not taken yet. */
export function WorkingIndicator({ view }: { readonly view: View }) {
  const { state } = useStore("conversation");
  const sentTo = state.conversations.get(viewKey(view))?.sentTo;
  const views = new Map((view.kind === "report" ? [] : conversationsOf(state, view)).map((each) => [viewKey(each), each]));
  if (sentTo !== undefined) views.set(viewKey(sentTo), sentTo);
  return <>{[...views].map(([key, source]) => {
    const conversation = state.conversations.get(key);
    const working = conversation?.working;
    const label = key === viewKey(view) ? undefined : source.kind === "main" ? "Main" : source.kind === "ticket" ? state.tickets.find((ticket) => ticket.ticketId === source.id)?.displayId ?? "Ticket" : undefined;
    const pending = conversation?.pending ?? [];
    // One key per conversation: the rows of both lists belong to it, and a re-render must not renumber them.
    return <Fragment key={key}>
      <PendingLines pending={pending} />
      {working === undefined ? null : <WorkingLine working={working} label={label} />}
    </Fragment>;
  })}</>;
}

function WorkingLine({ working, label }: { readonly working: Working; readonly label?: string }) {
  useTick(1000);
  const failed = working.kind === "error";
  const elapsed = Math.max(0, Math.floor((Date.now() - working.since) / 1000));
  return <div className={`conv-working flex items-center gap-2 py-2 font-mono text-xs ${failed ? "text-error" : "text-mute"}`} data-state={working.kind}>
    {failed || working.kind === "disconnected" ? <span aria-hidden="true">!</span> : <Spinner />}
    <span className="min-w-0 [overflow-wrap:anywhere]">{label === undefined ? "" : `${label} · `}{words(working)}</span>
    {working.kind === "tool" ? <span aria-hidden="true" className="tabular-nums" title="현재 연결에서 관찰한 실행 시간">{elapsed}s</span> : null}
  </div>;
}
