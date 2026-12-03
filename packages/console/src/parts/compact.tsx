// The Compact control beside a conversation's usage line: a button, then a confirmation that names the conversation and
// its size and says what compacting costs, then the running request with a Stop, then what it did.

import { useState } from "react";
import { useStore } from "../lib/hooks.ts";
import { titleOf } from "../state/actions/index.ts";
import { viewKey } from "../state/store.ts";
import type { View } from "../state/types.ts";

const button = "rounded-sm border border-solid border-soft px-2 text-xs text-ink disabled:opacity-60";

/** What compacting costs, as a person deciding should hear it. Main's summary is built without a model; an Executor's is one model call. */
export function costWords(view: View): string {
  return view.kind === "main"
    ? "Main의 요약은 모델 없이 Ticket 상태로 만듭니다. 다음 응답이 줄어든 앞부분을 한 번 새로 캐시하고(수십 센트 이하), 그 뒤 응답마다 다시 읽는 비용이 크게 줄어듭니다."
    : "요약 모델이 압축할 앞부분을 캐시 없이 한 번 읽습니다(Opus 5.5로 80만 토큰이면 약 $3). 그 뒤 응답마다 다시 읽는 비용이 크게 줄어듭니다.";
}

export function Compact({ view }: { readonly view: View }) {
  const key = viewKey(view);
  const { state, actions } = useStore(["compaction", key], "tickets");
  const [instructions, setInstructions] = useState("");
  const [busy, setBusy] = useState(false);
  if (view.kind === "all") return null;
  const ui = state.compactions.get(key);
  const name = view.kind === "main" ? "Main" : `Ticket "${titleOf(state, view)}"`;
  const act = async (body: () => Promise<void>) => {
    setBusy(true);
    await body();
    setBusy(false);
  };
  if (ui === undefined || ui.phase === "done") {
    return (
      <span className="compact inline-flex items-center gap-2">
        {ui?.said !== undefined && <span className="compact-said text-mute">{ui.said}</span>}
        <button type="button" className={`compact-open ${button}`} title="이 대화를 지금 압축합니다" onClick={() => void actions.askCompaction(view)}>
          압축
        </button>
      </span>
    );
  }
  if (ui.phase === "running") {
    const startedAt = ui.status?.last?.startedAt;
    return (
      <span className="compact inline-flex items-center gap-2">
        <span className="compact-running">{`${name} 압축 중${startedAt === undefined ? "" : ` (${((Date.now() - startedAt) / 1000).toFixed(0)}초)`}`}</span>
        {ui.error !== undefined && <span className="compact-error text-warn">{ui.error}</span>}
        <button type="button" className={`compact-stop ${button}`} disabled={busy} onClick={() => void act(() => actions.stopCompaction(view))}>
          중단
        </button>
      </span>
    );
  }
  const status = ui.status;
  const running = (status?.running.length ?? 0) > 0;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a group of controls in the usage line, like the Ticket stop's question.
    <span className="compact-ask flex w-full flex-wrap items-center gap-2" role="group" aria-label="압축 확인">
      <span className="compact-question text-ink">
        {status === undefined ? `${name} 대화의 크기를 읽는 중…` : `${name} 대화(약 ${status.tokens.toLocaleString("ko-KR")} 토큰)를 지금 압축할까요?`}
      </span>
      <span className="compact-cost w-full text-mute">{costWords(view)}</span>
      {running && <span className="compact-busy text-warn">이미 압축이 진행 중입니다</span>}
      {ui.error !== undefined && <span className="compact-error text-warn">{ui.error}</span>}
      <input
        className="compact-instructions min-w-0 flex-auto rounded-sm border border-solid border-soft px-2 text-xs"
        placeholder="남길 내용 (선택)"
        maxLength={2000}
        value={instructions}
        onChange={(event) => setInstructions(event.currentTarget.value)}
      />
      {running ? (
        <button type="button" className={`compact-stop ${button}`} disabled={busy} onClick={() => void act(() => actions.stopCompaction(view))}>
          중단
        </button>
      ) : (
        <button type="button" className={`compact-confirm ${button}`} disabled={busy || status === undefined} onClick={() => void act(() => actions.compactNow(view, instructions))}>
          압축
        </button>
      )}
      <button type="button" className={`compact-cancel ${button}`} disabled={busy} onClick={() => actions.closeCompaction(view)}>
        취소
      </button>
    </span>
  );
}
