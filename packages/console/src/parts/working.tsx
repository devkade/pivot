import { conversationsOf } from "../state/actions/selectors.ts";
import { useStore, useTick } from "../lib/hooks.ts";
import { viewKey } from "../state/store.ts";
import type { View, Working } from "../state/types.ts";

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

export function Spinner() {
  return <span aria-hidden="true" className="working-spinner inline-block size-3 shrink-0 rounded-full border-2 border-current border-r-transparent motion-safe:animate-spin-fast" />;
}

/** A badge observes the shared state; it never opens an extra connection for a hidden session. */
export function BusyMarker({ view }: { readonly view: View }) {
  const key = viewKey(view);
  const { state } = useStore(["conversation", key]);
  const working = state.conversations.get(key)?.working;
  if (working === undefined) return null;
  return <span className="session-working ml-1 inline-flex shrink-0 items-center text-mute" role="img" aria-label={words(working)} title={words(working)}>{working.kind === "error" || working.kind === "disconnected" ? <span className="text-error">!</span> : <Spinner />}</span>;
}

export function WorkingIndicator({ view }: { readonly view: View }) {
  const { state } = useStore("conversation");
  const sentTo = state.conversations.get(viewKey(view))?.sentTo;
  const views = new Map((view.kind === "report" ? [] : conversationsOf(state, view)).map((each) => [viewKey(each), each]));
  if (sentTo !== undefined) views.set(viewKey(sentTo), sentTo);
  return <>{[...views].map(([key, source]) => {
    const working = state.conversations.get(key)?.working;
    const label = key === viewKey(view) ? undefined : source.kind === "main" ? "Main" : source.kind === "ticket" ? state.tickets.find((ticket) => ticket.ticketId === source.id)?.displayId ?? "Ticket" : undefined;
    return working === undefined ? null : <WorkingLine key={key} working={working} label={label} />;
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
