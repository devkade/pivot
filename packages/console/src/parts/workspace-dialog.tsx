// The new-Workspace dialog: a picture of what making a Workspace will look like. It is UI only — there is no create
// path, so 만들기 stays disabled — and its open state is the store's (`workspaceOpen`), so the sidebar's +, its hint and
// the palette's row all open the same dialog. Escape or an outside click closes it and focus goes back where it was.

import { type KeyboardEvent as ReactKeyboardEvent, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cx } from "../lib/cx.ts";
import { useStore } from "../lib/hooks.ts";

type Preset = {
  readonly id: string;
  readonly name: string;
  readonly hint: string;
  readonly cols: readonly (readonly [string, number])[];
};

// The prototype's five compositions; the names are the console's own ("판" is a running Ticket's board, which the
// console shows as a Ticket).
const PRESETS: readonly [Preset, ...Preset[]] = [
  { id: "inbox-ticket", name: "Inbox + Ticket", hint: "목록 옆에 Ticket (지금 Inbox 배치)", cols: [["Inbox", 0.36], ["Ticket", 0.64]] },
  { id: "cols1", name: "1열", hint: "Ticket 한 판", cols: [["Ticket", 1]] },
  { id: "cols2", name: "2열", hint: "Ticket 둘 나란히", cols: [["Ticket", 0.5], ["Ticket", 0.5]] },
  { id: "cols3", name: "3열", hint: "목록 · Ticket · 실행", cols: [["목록", 0.26], ["Ticket", 0.44], ["실행", 0.3]] },
  { id: "ticket-board", name: "Ticket + 실행", hint: "Ticket 크게 + 지금 도는 것", cols: [["Ticket", 0.62], ["실행", 0.38]] },
];

const X = 4;
const Y = 4;
const W = 120;
const H = 72;

/** A wireframe of `cols`: the same drawing at thumbnail and preview size, labelled only in the preview. */
function Wire({ cols, labelled = false, className }: { readonly cols: readonly (readonly [string, number])[]; readonly labelled?: boolean; readonly className?: string }) {
  const gap = 3;
  const inner = W - X * 2 - gap * (cols.length - 1);
  let x = X;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className={className} aria-hidden="true">
      {cols.map(([name, ratio]) => {
        const width = inner * ratio;
        const rect = (
          <g key={`${name}-${x}`}>
            <rect x={x} y={Y} width={width} height={H - Y * 2} rx={3} className="fill-block stroke-soft" strokeWidth={1} />
            {labelled && (
              <text x={x + width / 2} y={H / 2 + 3} textAnchor="middle" className="fill-faint text-xs">
                {name}
              </text>
            )}
          </g>
        );
        x += width + gap;
        return rect;
      })}
    </svg>
  );
}

export function WorkspaceDialog({ fallbackFocus, shell }: { fallbackFocus: () => HTMLElement | null | undefined; shell: "desktop" | "phone" }) {
  const { actions, state } = useStore("workspace");
  const open = state.workspaceOpen;
  const input = useRef<HTMLInputElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const focusBefore = useRef<Element | null>(null);
  const wasOpen = useRef(false);
  const [preset, setPreset] = useState(PRESETS[0].id);
  const chosen = PRESETS.find((each) => each.id === preset) ?? PRESETS[0];

  useLayoutEffect(() => {
    if (open === wasOpen.current) return;
    wasOpen.current = open;
    if (open) {
      focusBefore.current = document.activeElement;
      setPreset(PRESETS[0].id);
      input.current?.focus();
    } else {
      // A hidden or inert opener cannot take focus (the list may still be open); use the shell's visible fallback.
      const visible = (node: HTMLElement) => node.isConnected && node.closest("[inert]") === null && node.checkVisibility();
      const before = focusBefore.current;
      const back = before instanceof HTMLElement && before !== document.body && visible(before) ? before : fallbackFocus();
      if (back && visible(back)) back.focus();
    }
  }, [open, fallbackFocus]);

  // Tab stays inside the dialog: the page behind it is inert, and the first and last controls wrap.
  function onTab(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Tab") return;
    const nodes = [...(sheet.current?.querySelectorAll<HTMLElement>("input, button:not([disabled]), [href]") ?? [])].filter((node) => node.offsetParent !== null);
    if (nodes.length === 0) return;
    const index = nodes.indexOf(document.activeElement as HTMLElement);
    const next = event.shiftKey ? (index <= 0 ? nodes.length - 1 : index - 1) : index === nodes.length - 1 || index === -1 ? 0 : index + 1;
    event.preventDefault();
    nodes[next]?.focus();
  }

  return createPortal(
    <div
      className="workspace-backdrop fixed inset-0 z-50 grid [place-items:start_center] overflow-y-auto bg-black/40 py-[8vh]"
      data-shell={shell}
      hidden={!open}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) actions.setWorkspaceOpen(false);
      }}
    >
      <div
        ref={sheet}
        className="workspace-dialog w-[min(640px,calc(100vw_-_24px))] rounded-lg border border-soft bg-paper p-4 shadow-[0_24px_60px_-12px_rgb(0_0_0/0.4)]"
        role="dialog"
        aria-modal="true"
        aria-label="새 Workspace"
        onKeyDown={onTab}
      >
        <h2 className="m-0 text-lg font-semibold">새 Workspace</h2>
        <p className="workspace-intro mt-2 mb-3 text-sm text-mute">
          {"Workspace는 Tab과 Pane을 담는 작업 공간입니다. 지금은 Inbox와 Main뿐이며, 아래는 직접 만들 때의 구성 화면 시안입니다. 아직 만들 수 없습니다."}
        </p>
        <label className="ws-f block">
          <span className="block text-xs font-semibold text-mute">이름</span>
          <input ref={input} className="ws-in mt-1 h-9 min-h-(--target) w-full rounded-sm border border-soft bg-paper px-3 text-sm" type="text" placeholder="예: 리뷰 대기" maxLength={24} aria-label="새 Workspace 이름" autoComplete="off" />
        </label>
        <div className="ws-lab mt-4 mb-1 text-xs font-semibold text-mute" id="ws-lab">배치 고르기</div>
        <div className="ws-presets grid grid-cols-2 gap-2 phone:grid-cols-1">
          {PRESETS.map((each) => (
            <button
              key={each.id}
              type="button"
              className={cx(
                "ws-pre flex items-center gap-3 rounded-md border px-2 py-2 text-left min-h-(--target)",
                each.id === preset ? "border-brand bg-block text-ink" : "border-soft text-mute hover:bg-block hover:text-ink",
              )}
              aria-pressed={each.id === preset}
              onClick={() => setPreset(each.id)}
            >
              <Wire cols={each.cols} className="h-12 w-20 flex-none" />
              <span className="min-w-0">
                <span className="block truncate text-sm text-ink">{each.name}</span>
                <span className="block text-xs text-mute">{each.hint}</span>
              </span>
            </button>
          ))}
        </div>
        <div className="ws-lab mt-4 mb-1 text-xs font-semibold text-mute">{`미리보기 · ${chosen.name}`}</div>
        <div className="ws-big rounded-md border border-soft bg-page p-2">
          <Wire cols={chosen.cols} labelled className="h-32 w-full" />
        </div>
        <div className="ws-act mt-4 flex items-center gap-2">
          <button type="button" className="min-h-(--target) min-w-(--target) rounded-sm px-3 text-sm text-mute hover:bg-block hover:text-ink" onClick={() => actions.setWorkspaceOpen(false)}>
            취소
          </button>
          <span className="flex-1" />
          <button type="button" className="min-h-(--target) min-w-(--target) rounded-sm border border-soft bg-block px-3 text-sm text-faint" disabled aria-disabled="true" title="아직 연결하지 않았습니다">
            만들기 · 구현 전
          </button>
        </div>
        <p className="mt-3 mb-0 text-xs text-faint">esc 닫기</p>
      </div>
    </div>,
    document.body,
  );
}
