// The full-page settings (#399): Models and Extensions, over the view the person left. It mounts on open and unmounts
// on close, so every open reads the host again; the view underneath is never touched, and closing returns to it.

import { useEffect, useLayoutEffect, useRef } from "react";
import { useConsole } from "../lib/console.tsx";
import { useStore } from "../lib/hooks.ts";
import { Extensions } from "./extensions.tsx";
import { InputMode } from "./input-mode.tsx";
import { Models } from "./models.tsx";
import type { Refresh } from "./panel-section.ts";

function InboxSettings() {
  const { state, actions } = useStore("sidebar");
  return (
    <section className="settings-section" aria-labelledby="settings-inbox">
      <h3 id="settings-inbox" className="m-0 mb-2 text-xs font-semibold text-mute">Inbox</h3>
      <label className="flex flex-wrap items-center gap-3 text-sm text-ink">
        <span>Ticket 그룹 기본 표시</span>
        <select className="inbox-group-default rounded-sm border border-soft bg-paper px-2 py-1 text-sm phone:text-[16px]" value={state.inboxGroupsCollapsed ? "collapsed" : "expanded"} onChange={(event) => actions.setInboxGroupsCollapsed(event.target.value === "collapsed")}>
          <option value="expanded">펼쳐 보기</option>
          <option value="collapsed">접어 보기</option>
        </select>
      </label>
      <p className="m-0 mt-2 text-xs text-mute">이 브라우저에 저장됩니다. 각 Ticket 옆 화살표로 따로 접거나 펼칠 수 있습니다.</p>
    </section>
  );
}

export function SettingsPage({ shell }: { readonly shell: "phone" | "desktop" }) {
  const { actions } = useConsole();
  const back = useRef<HTMLButtonElement>(null);
  const models = useRef<Refresh>(null);
  const inputMode = useRef<Refresh>(null);
  const extensions = useRef<Refresh>(null);

  useLayoutEffect(() => {
    void models.current?.();
    void inputMode.current?.();
    void extensions.current?.();
  }, []);

  // Opening moves focus to the way back; closing gives it to what opened settings, unless that is gone.
  useEffect(() => {
    const opener = document.activeElement;
    back.current?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected && opener.closest("[inert]") === null) opener.focus();
    };
  }, []);

  return (
    <div className="settings-page fixed inset-0 z-70 flex flex-col bg-paper" data-shell={shell} role="dialog" aria-modal="true" aria-label="설정">
      <header className="settings-head flex min-h-12 flex-none items-center gap-3 border-b border-hair bg-chrome px-4">
        <button
          ref={back}
          type="button"
          className="settings-back rounded-sm px-2 text-sm text-mute hover:bg-block hover:text-ink"
          onClick={() => actions.setPage(undefined)}
        >
          ← 돌아가기
        </button>
        <h1 className="m-0 text-sm font-semibold text-ink">설정</h1>
      </header>
      <div className="settings-body min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[860px] flex-col gap-8 px-6 py-6">
          <InboxSettings />
          <section className="settings-section" aria-labelledby="settings-models">
            <h3 id="settings-models" className="m-0 mb-2 text-xs font-semibold text-mute">
              모델
            </h3>
            <Models ref={models} api={actions.request} announce={actions.announce} modelSaved={actions.modelSaved} />
          </section>
          <section className="settings-section" aria-labelledby="settings-input">
            <h3 id="settings-input" className="m-0 mb-2 text-xs font-semibold text-mute">
              입력
            </h3>
            <InputMode ref={inputMode} api={actions.request} />
          </section>
          <section className="settings-section" aria-labelledby="settings-extensions">
            <h3 id="settings-extensions" className="m-0 mb-2 text-xs font-semibold text-mute">
              Extension
            </h3>
            <Extensions ref={extensions} api={actions.request} announce={actions.announce} />
          </section>
        </div>
      </div>
    </div>
  );
}
