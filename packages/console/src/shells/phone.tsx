// The phone frame (v29p): the centre alone, its tab bar holding the two drawer buttons at either end, then the location
// bar and the open document. The left drawer is the desktop's left sidebar (Inbox and Tickets), the right drawer is the
// desktop's right tab area, tabs and all; either lies over the centre under the tab bar, with a scrim that closes it.

import { useLayoutEffect, useRef } from "react";
import { cx } from "../lib/cx.ts";
import { useStore, useStoreEvent } from "../lib/hooks.ts";
import { ViewBody } from "../parts/center.tsx";
import { ViewTitle } from "../parts/header.tsx";
import { Icon } from "../parts/icons.tsx";
import { LeftSide, MainUnread, RAIL_BUTTON } from "../parts/left-side.tsx";
import { LocationBar } from "../parts/location-bar.tsx";
import { RightSide } from "../parts/right-side.tsx";
import { areaView, layoutView } from "../state/tab-areas.ts";
import type { Drawer } from "../state/store.ts";
import { shownIn } from "../state/store.ts";
import { BODY_PANEL_ID, TabBar, tabId } from "../parts/tab-bar.tsx";

const LEFT_ID = "phone-left";
const RIGHT_ID = "phone-right";
const DRAWER = "fixed bottom-0 z-45 flex w-[min(88vw,340px)] flex-col bg-chrome pb-[env(safe-area-inset-bottom)] top-[calc(44px+env(safe-area-inset-top))] [box-shadow:0_12px_32px_-8px_rgb(0_0_0/0.45)]";

function useVisualViewport() {
  const frame = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const element = frame.current;
    if (!viewport || !element) return;
    // The keyboard shrinks the visual viewport, not the page. Only the conversation gives up height.
    const fit = () => {
      element.style.height = `${viewport.height}px`;
      element.style.transform = viewport.offsetTop ? `translateY(${viewport.offsetTop}px)` : "";
    };
    fit();
    viewport.addEventListener("resize", fit);
    viewport.addEventListener("scroll", fit);
    return () => {
      viewport.removeEventListener("resize", fit);
      viewport.removeEventListener("scroll", fit);
    };
  }, []);
  return frame;
}

/** One end of the tab bar: the button that lays its drawer over the centre, pressed while that drawer is open. Main's
 * carries the count of its answers nobody has looked at, in the Inbox count's shape. */
function DrawerButton({ side, open, onClick }: { readonly side: "left" | "right"; readonly open: boolean; readonly onClick: () => void }) {
  const left = side === "left";
  return (
    <button
      type="button"
      className={cx(RAIL_BUTTON, "relative self-center aria-expanded:bg-block aria-expanded:text-ink", left ? "drawer-left-toggle" : "drawer-right-toggle")}
      aria-label={left ? "Inbox 열기" : "오른쪽 탭 열기"}
      title={left ? "Inbox와 Ticket" : "오른쪽 탭"}
      aria-controls={left ? LEFT_ID : RIGHT_ID}
      aria-expanded={open}
      onClick={onClick}
    >
      <Icon name={left ? "tray" : "message"} />
      {left ? null : <MainUnread className="absolute top-0.5 right-0.5" />}
    </button>
  );
}

export function Phone() {
  const { actions, store, state } = useStore("frame", "view", "tabs");
  const frame = useVisualViewport();
  const drawer = state.drawer;
  const centre = shownIn(state, "center");
  const toggle = (side: Exclude<Drawer, undefined>) => actions.setDrawer(store.state.drawer === side ? undefined : side);

  // The shell tells the store whether Main is in sight: an answer that arrives while the right drawer is shut — or while
  // it shows another tab — counts on Main's buttons until the drawer is opened on Main.
  const mainShown = drawer === "right" && areaView(state.layout, "right")?.kind === "main";
  useLayoutEffect(() => {
    actions.setMainShown(mainShown);
  }, [mainShown, actions]);

  // An opened drawer takes focus at its first control; a closed one hands it back to its button, never to the page.
  const opened = useRef<Drawer>(undefined);
  useLayoutEffect(() => {
    const before = opened.current;
    opened.current = drawer;
    if (drawer !== undefined && drawer !== before) frame.current?.querySelector<HTMLElement>(`#${drawer === "left" ? LEFT_ID : RIGHT_ID} button`)?.focus();
    const lost = document.activeElement === null || document.activeElement === document.body;
    if (drawer === undefined && before !== undefined && lost) frame.current?.querySelector<HTMLElement>(before === "left" ? ".drawer-left-toggle" : ".drawer-right-toggle")?.focus();
  }, [drawer, frame]);

  // Main, from Alt+M or the palette, is the right drawer: it opens on it rather than leaving it shut behind the centre.
  useStoreEvent("view", (detail) => {
    if (detail !== "main") return;
    if (areaView(store.state.layout, "right")?.kind === "main") actions.setDrawer("right");
  });
  // The palette's Inbox ends in the left drawer, on the Inbox.
  useStoreEvent("inbox", () => actions.setDrawer("left"));
  // `]` and the palette's row: the drawer on the Inbox closes, anything else opens it there.
  useStoreEvent("inbox-list", () => {
    if (store.state.drawer === "left" && store.state.leftView === "inbox") actions.setDrawer(undefined);
    else actions.openInbox();
  });
  const inboxListShown = drawer === "left" && state.leftView === "inbox";
  useLayoutEffect(() => {
    actions.setInboxListShown(inboxListShown);
  }, [inboxListShown, actions]);

  // The right drawer shows the right area, which folds itself away when its last tab goes: the drawer closes with it.
  useLayoutEffect(() => {
    if (drawer === "right" && layoutView(state.layout) !== undefined && areaView(state.layout, "right") === undefined) actions.setDrawer(undefined);
  }, [drawer, state.layout, actions]);

  return (
    <div ref={frame} className="frame phone fixed inset-x-0 top-0 flex h-full flex-col bg-paper" data-drawer={drawer}>
      {/* The page's one heading names the open view; the tab bar shows the same title as its selected tab. */}
      <h1 className="phone-heading sr-only"><ViewTitle /></h1>
      <TabBar area="center" chip start={<DrawerButton side="left" open={drawer === "left"} onClick={() => toggle("left")} />} end={<DrawerButton side="right" open={drawer === "right"} onClick={() => toggle("right")} />} />
      <section className="phone-item body flex min-h-0 flex-1 flex-col" aria-label="열린 대화" inert={drawer !== undefined}>
        <LocationBar view={centre} />
        <div className="body-content flex min-h-0 min-w-0 flex-1 flex-col" role="tabpanel" id={BODY_PANEL_ID} aria-labelledby={centre === undefined ? undefined : tabId("center", centre)}>
          <ViewBody view={centre} area="center" />
        </div>
      </section>
      {drawer === undefined ? null : (
        <button type="button" tabIndex={-1} className="scrim fixed inset-x-0 bottom-0 top-[calc(44px+env(safe-area-inset-top))] z-44 bg-[oklch(0_0_0/0.45)]" aria-label="서랍 닫기" onClick={() => actions.setDrawer(undefined)} />
      )}
      <aside id={LEFT_ID} className={cx("sidebar lside drawer-left left-0", DRAWER)} aria-label="Inbox와 Ticket" hidden={drawer !== "left"}>
        <LeftSide heading="p" />
      </aside>
      <aside id={RIGHT_ID} className={cx("mainbar rside drawer-right right-0", DRAWER)} aria-label="오른쪽 탭" hidden={drawer !== "right"}>
        <RightSide />
      </aside>
    </div>
  );
}
