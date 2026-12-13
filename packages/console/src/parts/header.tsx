import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { cx } from "../lib/cx.ts";
import { useStore } from "../lib/hooks.ts";
import { titleOf } from "../state/actions/index.ts";
import { connectionWords, healthSummary } from "../state/status.ts";
import { MAIN, sameView, viewKey } from "../state/store.ts";
import { updateChip } from "../state/update.ts";

/** Where the popover is drawn: under the chip, inside the window, on the page's 4 px grid. */
interface Place {
  readonly top: number;
  readonly left: number;
  readonly width: number;
}

/** One press the popover offers, named the way the host's action reads. */
type UpdatePress = { readonly kind: "check" } | { readonly kind: "apply" } | { readonly kind: "restart"; readonly when: "now" | "after-work" } | { readonly kind: "cancel" };

/**
 * The update chip: which channel this tree follows, how far behind it is, and what an update would need afterwards. The
 * count is read-only; the buttons are the only thing here that writes, and each names one step a person chose: the pull
 * with its install and page build, then the restart, now or once the work ends, or not at all. Absent where the check is
 * off or a host is too old to answer, leaving the header exactly as it was.
 */
export function Update() {
  const { state, actions } = useStore("update");
  // Where the popover is drawn: React holds it, so a re-render keeps it.
  const [place, setPlace] = useState<Place | undefined>(undefined);
  const details = useRef<HTMLDetailsElement>(null);
  // A click anywhere outside the popover closes it, as a menu closes, and Escape does too: a person does not have to find
  // the chip again to put it away. The listener is attached once and asks the disclosure whether it is open, so its
  // lifetime never depends on a render: a click inside (reading the commits, pressing a button) leaves it alone.
  useEffect(() => {
    const away = (event: Event): void => {
      const node = details.current;
      if (node === null || !node.open) return;
      if (event.target instanceof Node && node.contains(event.target)) return;
      node.open = false;
    };
    const key = (event: KeyboardEvent): void => {
      const node = details.current;
      if (event.key === "Escape" && node !== null && node.open) node.open = false;
    };
    document.addEventListener("pointerdown", away, true);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      document.removeEventListener("keydown", key);
    };
  }, []);
  const info = state.update;
  if (info === undefined || info.kind === "none" || info.kind === "off") return null;
  const chip = updateChip(info, Date.now());
  const press = (action: UpdatePress): void => {
    if (action.kind === "apply") void actions.applyUpdate(info);
    else if (action.kind === "restart") void actions.restartUpdate(action.when);
    else if (action.kind === "check") void actions.checkDev();
    else void actions.cancelUpdate(chip.cancelId);
  };
  return (
    <details
      ref={details}
      open={state.updateOpen}
      className="update min-w-0 flex-none font-sans text-xs leading-auto"
      onToggle={({ currentTarget }) => {
        state.updateOpen = currentTarget.open;
        // The bars that hold the chip clip their overflow, so the popover is drawn over the page, under the chip. The
        // page's spacing is a 4 px grid, and a fixed box's insets are measured with it: snap the placement to it.
        const summary = currentTarget.querySelector("summary");
        if (!currentTarget.open || summary === null) return;
        const snap = (value: number): number => Math.round(value / 4) * 4;
        const box = summary.getBoundingClientRect();
        const width = Math.min(360, window.innerWidth - 16);
        setPlace({ top: snap(box.bottom + 4), left: Math.max(8, Math.min(snap(box.left), snap(window.innerWidth - width - 8))), width });
      }}
    >
      <summary
        className={cx(
          "update-summary inline-flex min-h-(--target) cursor-pointer list-none items-center gap-1 rounded-sm px-1 whitespace-nowrap [&::-webkit-details-marker]:hidden",
          chip.attention ? "text-warn" : "text-mute",
        )}
      >
        {chip.label}
      </summary>
      <UpdatePopover chip={chip} place={place} onPress={press} />
    </details>
  );
}

/**
 * The popover a person reads, as the chip's words: what the channel holds and this tree has, the lists, and the presses.
 * A function of its props with no store of its own, so a test draws it without a browser (`test/update.test.ts`); a press
 * is only offered when the caller can carry it out.
 */
export function UpdatePopover({ chip, place, onPress }: { readonly chip: ReturnType<typeof updateChip>; readonly place?: Place; readonly onPress?: (action: UpdatePress) => void }) {
  const prepared = chip.state === "prepared";
  const retry = chip.state === "failed" || chip.actions.cancel;
  const presses = [
    ...(chip.check ? [{ key: "check", label: "업데이트 확인", title: "origin/dev의 최신 버전을 확인합니다", run: { kind: "check" } as const }] : []),
    ...(chip.actions.apply ? [{ key: "apply", label: chip.dev && prepared ? "준비한 업데이트 이어서 적용" : retry ? "다시 시도" : "업데이트", title: chip.release ? "게시된 릴리스로 전체 설치를 전환하고 서비스를 재시작합니다" : chip.dev ? "검사와 준비를 마치고 작업 종료 후 적용한 다음 정상 작동을 확인합니다" : "채널을 당겨오고, 필요한 의존성을 설치하고, 콘솔을 빌드합니다. 실행 중인 프로세스는 그대로 둡니다", run: { kind: "apply" } as const }] : []),
    ...(chip.actions.restartNow ? [{ key: "now", label: prepared ? "지금 적용" : "지금 재시작", title: "새 프로세스를 바로 시작합니다. 진행 중인 Main의 답변은 중단됩니다", run: { kind: "restart", when: "now" } as const }] : []),
    ...(chip.actions.restartAfterWork ? [{ key: "after", label: prepared ? "작업 종료 후 적용" : "작업 종료 후 재시작", title: "작업 중인 Ticket과 Main의 압축이 끝나면 재시작합니다", run: { kind: "restart", when: "after-work" } as const }] : []),
    ...(chip.actions.cancel ? [{ key: "cancel", label: "나중에", title: "준비된 업데이트를 그만두고 지금 코드로 계속 실행합니다", run: { kind: "cancel" } as const }] : []),
  ];
  return (
    <div
      className="update-popover fixed z-20 m-0 flex min-w-64 flex-col gap-2 overflow-y-auto rounded-md border border-solid border-soft bg-paper px-3 py-2 font-sans text-xs leading-auto whitespace-normal text-ink shadow-[0_8px_24px_-8px_rgb(0_0_0/0.3)] max-h-[60vh]"
      style={place === undefined ? undefined : { top: `${place.top}px`, left: `${place.left}px`, width: `${place.width}px` }}
    >
      <span className="update-heading text-ink">{chip.heading}</span>
      {chip.progress?.map((line) => <span key={line}>{line}</span>)}
      <span className="update-channel text-mute">{chip.channel}</span>
      {chip.versions.length === 0 ? null : (
        <ul className="update-versions m-0 grid list-none gap-1 pl-0 font-mono">
          {chip.versions.map((version) => (
            <li key={version} className="py-0.5 text-mute">
              {version}
            </li>
          ))}
        </ul>
      )}
      {chip.block === undefined ? null : <span className="update-block text-warn">{chip.block}</span>}
      {chip.prepare === undefined ? null : prepared ? (
        <section className="update-prepare flex flex-col gap-1 text-mute">
          {chip.prepare.lines.map((line) => <span key={line}>{line}</span>)}
        </section>
      ) : (
        <section className="update-section update-prepare flex flex-col gap-1">
          <span className="font-semibold text-mute">{chip.prepare.phase === "failed" ? "업데이트" : "업데이트 진행"}</span>
          <ul className="m-0 list-disc pl-4">
            {chip.prepare.lines.map((line) => (
              <li key={line} className={cx("py-0.5", chip.prepare?.phase === "failed" && "text-warn")}>
                {line}
              </li>
            ))}
          </ul>
        </section>
      )}
      {chip.warning === undefined ? null : <span className="update-warning text-warn">{chip.warning}</span>}
      {chip.notes.length === 0 ? null : (
        <section className="update-section update-notes flex flex-col gap-1">
          {/* The host reads the added bullets of the whole incoming `CHANGELOG.md` diff, so a bullet may already sit
              under a released version: this heading says what the list holds, never when a bullet landed (#564). */}
          <span className="font-semibold text-mute">변경 사항</span>
          <ul className="m-0 list-disc pl-4">
            {chip.notes.map((note) => (
              <li key={note} className="py-0.5">
                {note}
              </li>
            ))}
          </ul>
        </section>
      )}
      {chip.commits.length === 0 ? null : (
        // One commit a line, the sha beside its subject: a list with no marker keeps the page's default indent off it.
        <ul className="update-commits m-0 grid list-none gap-1 pl-0">
          {chip.commits.map((commit) => (
            <li key={commit.sha} className="flex min-w-0 gap-2">
              <span className="flex-none font-mono text-mute">{commit.sha}</span>
              <span className="min-w-0 truncate">{commit.subject}</span>
            </li>
          ))}
        </ul>
      )}
      {chip.needs.length === 0 ? null : (
        <section className="update-section update-needs flex flex-col gap-1">
          <span className="font-semibold text-mute">업데이트에 필요한 것</span>
          <ul className="m-0 list-disc pl-4">
            {chip.needs.map((need) => (
              <li key={need} className="py-0.5">
                {need}
              </li>
            ))}
          </ul>
        </section>
      )}
      {chip.owed.length === 0 ? null : (
        <section className="update-section update-owed flex flex-col gap-1">
          <span className="font-semibold text-mute">지금 필요한 것</span>
          <ul className="m-0 list-disc pl-4 text-warn">
            {chip.owed.map((need) => (
              <li key={need} className="py-0.5">
                {need}
              </li>
            ))}
          </ul>
        </section>
      )}
      {presses.length === 0 || onPress === undefined ? null : (
        <section className="update-actions flex flex-wrap gap-2">
          {presses.map((entry) => (
            <button
              key={entry.key}
              type="button"
              className={cx("update-action rounded-sm border border-solid border-soft px-2 text-xs leading-auto", (prepared && entry.key === "now") || (retry && entry.key === "apply") ? "bg-brand text-on-brand" : "text-ink")}
              title={entry.title}
              onClick={() => onPress(entry.run)}
            >
              {entry.label}
            </button>
          ))}
        </section>
      )}
      <span className="update-checked text-mute">{chip.checked}</span>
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
        className={cx("health-summary flex min-h-(--target) cursor-pointer list-none items-center [&::-webkit-details-marker]:hidden", (words.attention || state.health.failed) && "text-warn")}
        onClick={() => setOpen(!open)}
      >
        <span className="min-w-0 truncate">{words.label}</span>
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
  const visible = (withMain || sameView(state.view, MAIN)) && state.conversations.get(viewKey(MAIN))?.working?.id !== undefined;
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
