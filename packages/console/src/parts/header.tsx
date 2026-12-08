import { useLayoutEffect, useRef, useState } from "react";
import { cx } from "../lib/cx.ts";
import { useStore } from "../lib/hooks.ts";
import { entriesOfView, titleOf } from "../state/actions/index.ts";
import { buildRows } from "../state/rows.ts";
import { connectionWords, healthSummary } from "../state/status.ts";
import { MAIN, sameView, viewKey } from "../state/store.ts";

/** The instance and its home, so a dev page is never mistaken for prod. */
export function Identity() {
  const { state } = useStore("access");
  const identity = state.access?.identity;
  const nonDefault = identity !== undefined && !identity.defaultHome;
  return (
    <div className={cx("identity flex flex-col gap-0 border-b border-solid px-3 pt-3 pb-2", nonDefault ? "non-default-home border-warn" : "border-hair")}>
      <span className={cx("identity-instance text-sm font-semibold", nonDefault && "text-warn")}>{identity?.instance ?? ""}</span>
      <span className="identity-home truncate font-mono text-xs leading-auto text-mute">{identity?.home ?? ""}</span>
    </div>
  );
}

export function ViewTitle() {
  const { state } = useStore("view", "tickets", "ticket");
  return (
    <span className="view-title font-sans text-sm leading-auto font-semibold text-ink empty:hidden phone:min-w-0 phone:flex-auto phone:overflow-hidden phone:text-ellipsis">
      {titleOf(state, state.view)}
    </span>
  );
}

// One line for the whole board; the entries open under it, those not ok first. A failed read keeps the last state.
export function Health() {
  const { state } = useStore("health");
  const words = healthSummary(state.health, Date.now());
  const [open, setOpen] = useState(false);
  const details = useRef<HTMLDetailsElement>(null);
  const list = useRef<HTMLUListElement>(null);
  // The sidebar clips its overflow, so the entries are fixed over the page, just above the line they opened from. The
  // footer grows when the instance and its address arrive, so the place follows the footer, not the moment of opening.
  useLayoutEffect(() => {
    if (!open) return;
    const node = details.current;
    const menu = list.current;
    const summary = node?.querySelector("summary");
    if (!node || !menu || !summary) return;
    const place = () => {
      const box = summary.getBoundingClientRect();
      menu.style.left = `${box.left}px`;
      menu.style.bottom = `${Math.max(8, innerHeight - box.top + 8)}px`;
    };
    place();
    const observer = new ResizeObserver(place);
    if (node.parentElement) observer.observe(node.parentElement);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [open]);
  return (
    <details
      ref={details}
      className={cx("health min-w-0 flex-auto font-sans text-xs leading-auto", words.attention && "attention", state.health.failed && "stale")}
      hidden={words.label === ""}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: A summary is the disclosure's own keyboard-operable control; this only follows its native toggle. */}
      <summary
        className={cx("health-summary cursor-pointer list-none truncate [&::-webkit-details-marker]:hidden", (words.attention || state.health.failed) && "text-warn")}
        onClick={() => setOpen(!open)}
      >
        {words.label}
      </summary>
      <ul ref={list} className="health-list fixed z-20 m-0 max-h-[50vh] max-w-[min(640px,calc(100vw-32px))] list-none overflow-y-auto rounded-md border border-solid border-soft bg-paper px-3 py-2 whitespace-normal text-ink shadow-[0_8px_24px_-8px_rgb(0_0_0/0.3)]">
        {words.entries.map((entry) => (
          <li key={entry.key} className={cx("health-entry grid grid-cols-[auto_auto_1fr] gap-3 py-0.5 font-mono text-xs leading-auto", entry.status !== "ok" && "attention")}>
            <span className="health-key">{entry.key}</span>
            <span className={cx("health-status", entry.status !== "ok" && "text-warn")}>{entry.status}</span>
            <span className="health-detail [overflow-wrap:anywhere] text-mute">{entry.detail ?? ""}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** The tailnet address while the door is up, with a copy button. */
export function Tailnet() {
  const { state } = useStore("access");
  const url = state.access?.state === "ready" ? state.access.url : undefined;
  return (
    <span className="tailnet ml-auto font-mono text-xs leading-auto text-mute">
      {url ? (
        <>
          <span>{url}</span>
          <button type="button" className="ml-2 rounded-sm border border-solid border-soft px-2 text-xs" onClick={() => void navigator.clipboard?.writeText(`${url}/`)}>
            복사
          </button>
        </>
      ) : null}
    </span>
  );
}

// Live, reconnecting, or cannot reach Pivot with a Retry; the raw error sits in its own detail, never in the label.
export function Connection() {
  const { state, actions } = useStore("connection");
  const { connected, connFailures, lastEventAt, connDetail } = state;
  const words = connectionWords({ connected, failures: connFailures, lastEventAt, detail: connDetail }, Date.now());
  const down = words.state !== "live";
  return (
    <span className={cx("conn inline-flex min-w-0 items-center gap-2 font-mono text-xs leading-auto", down && "down text-warn")} data-state={words.state} title={words.detail ?? ""}>
      <span className={cx("dot size-2 flex-none rounded-full", down ? "bg-warn" : "bg-ok")} />
      <span className="conn-text overflow-hidden text-ellipsis">{words.label}</span>
      <span className="conn-detail min-w-0 flex-[0_1_auto] overflow-hidden text-ellipsis text-mute phone:hidden" hidden={words.detail === undefined}>
        {words.detail ?? ""}
      </span>
      <button type="button" className="conn-retry flex-none rounded-sm border border-solid border-soft px-2 text-xs leading-auto text-ink" hidden={!words.retry} onClick={actions.reconnect}>
        다시 시도
      </button>
    </span>
  );
}

/** `withMain` sits beside Main; without it the button shows only while Main is the open view. */
export function StopMain({ withMain = false }: { readonly withMain?: boolean }) {
  const { state, actions } = useStore("view", ["conversation", viewKey(MAIN)]);
  const [stopping, setStopping] = useState(false);
  const visible = (withMain || sameView(state.view, MAIN)) && buildRows(entriesOfView(state, MAIN)).working;
  return (
    <button
      type="button"
      className="stop-main shrink-0 rounded-sm border border-solid border-soft px-2 text-xs text-ink disabled:opacity-60 phone:leading-auto"
      title="Main의 실행을 중지합니다. 대기 중인 메시지는 그대로 남아 다음에 답합니다."
      hidden={!visible}
      disabled={stopping}
      onClick={async () => {
        setStopping(true);
        await actions.stopMain();
        setStopping(false);
      }}
    >
      중지
    </button>
  );
}
