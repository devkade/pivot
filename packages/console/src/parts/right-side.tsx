// The right tab area: the centre's equal. Its own tab bar (any number of tabs, of any kind), its own location bar and the
// tab it shows, on the desktop's third column and in the phone's right drawer. A right area with no tabs folds itself
// away; a person who opens it by hand gets the empty state, its words and the two ways on from there.

import { cx } from "../lib/cx.ts";
import { useStore } from "../lib/hooks.ts";
import { shownIn } from "../state/store.ts";
import { Icon } from "./icons.tsx";
import { LocationBar } from "./location-bar.tsx";
import { RAIL_BUTTON } from "./rail.tsx";
import { ViewBody } from "./center.tsx";
import { RIGHT_PANEL_ID, TabBar, tabId } from "../parts/tab-bar.tsx";

/** `onFold` is the desktop's fold control; the phone's drawer has its own close button. */
export function RightSide({ onFold }: { readonly onFold?: () => void }) {
  const { state } = useStore("frame", "view", "tabs");
  const view = shownIn(state, "right");
  return (
    <>
      <TabBar
        area="right"
        end={
          onFold === undefined ? undefined : (
            <button type="button" className={cx(RAIL_BUTTON, "toggle-main side-toggle self-center")} aria-expanded="true" aria-label="오른쪽 영역 접기" title="오른쪽 영역 접기 (Main은 Alt+M)" onClick={onFold}>
              <span className="-scale-x-100"><Icon name="fold" /></span>
            </button>
          )
        }
      />
      <LocationBar view={view} nav={false} />
      <div className="body-content flex min-h-0 min-w-0 flex-1 flex-col" role="tabpanel" id={RIGHT_PANEL_ID} aria-labelledby={view === undefined ? undefined : tabId("right", view)}>
        {view === undefined ? <EmptyRight onFold={onFold} /> : <ViewBody view={view} area="right" />}
      </div>
    </>
  );
}

/** What a hand-opened right area says: it holds nothing, and here is how to fill it. It never invents a Main tab. */
function EmptyRight({ onFold }: { readonly onFold?: () => void }) {
  const { actions } = useStore("tabs");
  return (
    <div className="empty-area body-empty grid min-h-full flex-1 content-center justify-center gap-2 overflow-y-auto px-6 py-8 text-center [grid-template-columns:min(300px,100%)]">
      <p className="empty-area-title m-0 text-sm font-semibold text-ink">오른쪽에 열린 탭이 없습니다</p>
      <p className="empty-area-note m-0 text-sm text-mute">탭을 이곳으로 끌어오거나 탭 메뉴에서 &lsquo;오른쪽으로 이동&rsquo;을 선택하세요.</p>
      <button type="button" className="empty-area-new mt-2 flex h-10 w-full items-center justify-center gap-2 rounded-lg text-sm text-ink [box-shadow:inset_0_0_0_1px_var(--soft)] hover:bg-block" onClick={() => actions.openNewTab("right")}>
        <Icon name="plus" size={14} />
        <span>오른쪽에 새 탭</span>
      </button>
      {onFold === undefined ? null : (
        <button type="button" className="empty-area-fold flex h-10 w-full items-center justify-center gap-2 rounded-lg text-sm text-mute hover:bg-block hover:text-ink" onClick={onFold}>
          <span className="-scale-x-100"><Icon name="fold" size={14} /></span>
          <span>오른쪽 영역 접기</span>
        </button>
      )}
    </div>
  );
}
