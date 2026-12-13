// The messages a person sent that the conversation has not taken yet, docked directly above the composer: one panel,
// outside the transcript, so scrolling the conversation never moves it. Each row says how the message reaches a run that is
// already going (Queue waits for that run to end, Steering joins it at its next tool boundary), shows its first line, and
// carries the two things a person wants there: take it back, or take it back into the composer to edit and send again.

import { useStore } from "../lib/hooks.ts";
import { MAIN, viewKey } from "../state/store.ts";
import { destinationOf } from "../state/actions/selectors.ts";
import type { PendingInput, View } from "../state/types.ts";
import { Icon } from "./icons.tsx";

/** What one waiting message waits for, in the person's own terms, with the icon and colour that separate the two modes. */
function modeOf(mode: PendingInput["mode"]): { readonly label: string; readonly words: string; readonly icon: "clock" | "steer"; readonly tone: string } {
  if (mode === "steer") return { label: "Steering", words: "다음 도구 경계에서 반영", icon: "steer", tone: "text-brand" };
  if (mode === "queue") return { label: "Queue", words: "지금 턴이 끝나면 처리", icon: "clock", tone: "text-mute" };
  return { label: "대기", words: "호스트가 모드를 알려 주지 않았습니다", icon: "clock", tone: "text-mute" };
}

/** The first line of what was sent: the row stays one line, however much was written. */
function preview(text: string): string {
  const [line = ""] = text.split("\n");
  return line.length > 96 ? `${line.slice(0, 96)}…` : line;
}

function PendingRow({ input, destination, cancel, edit }: {
  readonly input: PendingInput;
  readonly destination: View;
  readonly cancel: (view: View, id: string) => Promise<boolean> | void;
  readonly edit: (view: View, id: string) => Promise<boolean> | void;
}) {
  const mode = modeOf(input.mode);
  return (
    <li className="pending-row flex h-9 items-center gap-2 px-2 phone:h-11 phone:gap-1" data-pending-id={input.id} data-mode={input.mode ?? "unknown"} data-sent-to={viewKey(destination)}>
      <span className={mode.tone}><Icon name={mode.icon} size={14} /></span>
      <span className={`pending-label w-16 flex-none text-xs font-semibold ${mode.tone}`} title={mode.words}>{mode.label}</span>
      <span className="pending-text min-w-0 flex-1 truncate text-xs text-faint" title={input.text}>{preview(input.text)}</span>
      <button
        type="button"
        className="pending-edit grid size-8 phone:size-11 flex-none place-items-center rounded-sm text-mute hover:bg-block hover:text-ink"
        title="이 메시지를 입력창으로 가져와 고쳐 보냅니다"
        aria-label={`대기 중인 메시지 고치기: ${preview(input.text)}`}
        onClick={() => void edit(destination, input.id)}
      >
        <Icon name="compose" size={14} />
      </button>
      <button
        type="button"
        className="pending-cancel grid size-8 phone:size-11 flex-none place-items-center rounded-sm text-mute hover:bg-block hover:text-ink"
        title="이 메시지를 취소합니다 (코어에서 실행되지 않습니다)"
        aria-label={`대기 중인 메시지 취소: ${preview(input.text)}`}
        onClick={() => void cancel(destination, input.id)}
      >
        <Icon name="close" size={14} />
      </button>
    </li>
  );
}

/** The panel itself, without the store: nothing waiting draws nothing, and three rows is as tall as it gets. */
export function PendingRows({ pending, destination, cancel, edit }: {
  readonly pending: readonly PendingInput[];
  readonly destination: View;
  readonly cancel: (view: View, id: string) => Promise<boolean> | void;
  readonly edit: (view: View, id: string) => Promise<boolean> | void;
}) {
  if (pending.length === 0) return null;
  return (
    <section className="pending-dock mx-auto mb-1 w-[min(--spacing(184),100%)] rounded-md border border-solid border-soft bg-paper shadow-[0_2px_10px_-6px_rgb(0_0_0/0.35)]" aria-label="보내고 기다리는 메시지" aria-live="polite">
      <ul className="pending-rows m-0 max-h-[6.75rem] phone:max-h-[8.25rem] list-none overflow-y-auto p-0">
        {pending.map((input) => (
          <PendingRow key={input.id} input={input} destination={destination} cancel={cancel} edit={edit} />
        ))}
      </ul>
    </section>
  );
}

/** The dock above the composer, bound to the conversation the message was sent to (Main, for a Report's follow-up). */
export function PendingDock({ view }: { readonly view: View }) {
  const { state, actions } = useStore("conversation", ["composer", viewKey(view)], "tickets");
  const destination = destinationOf(state, view).to === "ticket" ? view : MAIN;
  const pending = state.conversations.get(viewKey(destination))?.pending ?? [];
  return <PendingRows pending={pending} destination={destination} cancel={actions.cancelPending} edit={(target, id) => actions.editPending(target, id, view)} />;
}
