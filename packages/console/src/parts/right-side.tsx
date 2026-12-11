// v29p's right sidebar, the desktop's third column and the phone's right drawer: a first row that switches between Main
// and the job list (and folds the sidebar on the desktop), then either Main's head (how many follow-up requests went
// out, and that 확인함 sends nothing here), its conversation and its composer, or the job list itself. The left sidebar
// splits Inbox and Tickets the same way.

import { cx } from "../lib/cx.ts";
import { CONVERSATION_CLASS } from "../lib/classes.ts";
import { useStore } from "../lib/hooks.ts";
import { MAIN } from "../state/store.ts";
import { Composer } from "./composer.tsx";
import { Conversation } from "./conversation.tsx";
import { StopMain } from "./header.tsx";
import { Icon } from "./icons.tsx";
import { JobsPane } from "./jobs.tsx";
import { RAIL_BUTTON, RAIL_TOP } from "./left-side.tsx";
import { Usage } from "./usage.tsx";

export function RightSide({ onFold }: { readonly onFold?: () => void }) {
  const { state, actions } = useStore("frame");
  const main = state.rightView === "main";
  return (
    <>
      <div className={RAIL_TOP}>
        <button type="button" className={cx(RAIL_BUTTON, "right-main")} aria-label="Main 보기" title="Main" aria-pressed={main} onClick={() => actions.setRightView("main")}>
          <Icon name="message" />
        </button>
        <button type="button" className={cx(RAIL_BUTTON, "right-jobs")} aria-label="작업 목록 보기" title="작업 목록" aria-pressed={!main} onClick={() => actions.setRightView("jobs")}>
          <Icon name="jobs" />
        </button>
        <span className="flex-1" />
        {main && (
          <button type="button" className={cx(RAIL_BUTTON, "main-center")} aria-label="Main을 가운데 탭에도 열기" title="가운데 탭에도 열기" onClick={() => actions.openMainTab()}>
            <Icon name="maximize" size={16} />
          </button>
        )}
        {onFold === undefined ? null : (
          <>
            <button
              type="button"
              className="mainbar-wide mx-px h-6 flex-none rounded-sm px-2 text-xs text-mute [box-shadow:inset_0_0_0_1px_var(--hair)] hover:bg-block hover:text-ink aria-pressed:bg-[var(--selection)] aria-pressed:text-ink aria-pressed:[box-shadow:none]"
              aria-pressed={state.mainWide}
              title={state.mainWide ? "Main을 기본 폭으로" : "Main을 넓게"}
              onClick={() => actions.setMainWide(!state.mainWide)}
            >
              {state.mainWide ? "기본" : "넓게"}
            </button>
            <button type="button" className={cx(RAIL_BUTTON, "toggle-main side-toggle")} aria-expanded="true" aria-label="오른쪽 사이드바 접기" title="오른쪽 사이드바 (Alt+M)" onClick={onFold}>
              <span className="-scale-x-100"><Icon name="fold" /></span>
            </button>
          </>
        )}
      </div>
      {main ? (
        <>
          <div className="rhead mainbar-head flex flex-none items-center gap-2 px-3 pt-2 pb-1">
            <h2 className="mainbar-title m-0 text-sm font-semibold whitespace-nowrap text-ink">Main</h2>
            <FollowUps />
            <span className="flex-1" />
            <StopMain withMain />
            <span className="rhead-sub truncate font-mono text-xs text-faint">확인함은 오지 않음</span>
          </div>
          <div className={CONVERSATION_CLASS}>
            <Conversation view={MAIN} />
          </div>
          <div className="center-composer flex-none">
            <Composer view={MAIN} />
            <Usage view={MAIN} />
          </div>
        </>
      ) : (
        <>
          <div className="rhead jobs-head flex flex-none items-center gap-2 px-3 pt-2 pb-1">
            <h2 className="jobs-title m-0 text-sm font-semibold whitespace-nowrap text-ink">작업</h2>
          </div>
          <JobsPane />
        </>
      )}
    </>
  );
}

/** How many follow-up requests this page sent Main from a Report's document, as v29p's head counts them. */
function FollowUps() {
  const { state } = useStore("follow-ups");
  if (state.followUps === 0) return null;
  return <span className="follow-ups flex-none rounded-full bg-[color-mix(in_oklch,var(--brand)_14%,transparent)] px-2 text-xs leading-5 text-brand">{`후속 요청 ${state.followUps}`}</span>;
}
