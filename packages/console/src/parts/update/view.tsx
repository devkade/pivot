// React owns mount and disposal. The tab owns the disclosure, and the Host reports job progress.
import { Component, type ComponentType, type RefObject, Suspense, useEffect, useRef, useState } from "react";
import { cx } from "../../lib/cx.ts";
import type { UpdateChip } from "./chip.ts";

/** Where the popover is drawn: under the chip, inside the window, on the page's 4 px grid. */
interface Place {
  readonly top: number;
  readonly left: number;
  readonly width: number;
}

/** A tab supplies only the commands available for the displayed update. */
export interface UpdateViewProps {
  readonly chip: UpdateChip;
  readonly open: boolean;
  readonly onOpen: (open: boolean) => void;
  readonly commands: Partial<Readonly<Record<"apply" | "check" | "now" | "after" | "cancel", () => void>>>;
}

/** Keep dismissal listeners scoped to this mounted disclosure. */
function mount(details: RefObject<HTMLDetailsElement | null>) {
  const away = (event: Event): void => {
    const node = details.current;
    if (!node?.open || (event.target instanceof Node && node.contains(event.target))) return;
    node.open = false;
  };
  const key = (event: KeyboardEvent): void => {
    const node = details.current;
    if (event.key === "Escape" && node?.open) node.open = false;
  };
  document.addEventListener("pointerdown", away, true);
  document.addEventListener("keydown", key);
  return function dispose() {
    document.removeEventListener("pointerdown", away, true);
    document.removeEventListener("keydown", key);
  };
}

/** The built-in view stays in the Console bundle even when another view fails to load. */
function BuiltIn({ chip, open, onOpen, commands }: UpdateViewProps) {
  const [place, setPlace] = useState<Place | undefined>(undefined);
  const details = useRef<HTMLDetailsElement>(null);
  useEffect(() => mount(details), []);
  return (
    <details
      ref={details}
      open={open}
      className="update min-w-0 flex-none font-sans text-xs leading-auto"
      onToggle={({ currentTarget }) => {
        onOpen(currentTarget.open);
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
      <UpdatePopover chip={chip} place={place} commands={commands} />
    </details>
  );
}

/** Show the notes and only the commands supplied by the tab. */
export function UpdatePopover({ chip, place, commands = {} }: { readonly chip: UpdateChip; readonly place?: Place; readonly commands?: UpdateViewProps["commands"] }) {
  const prepared = chip.state === "prepared";
  const retry = chip.state === "failed" || chip.actions.cancel;
  const presses = [
    ...(commands.check ? [{ key: "check", label: "업데이트 확인", title: "origin/dev의 최신 버전을 확인합니다", run: commands.check }] : []),
    ...(commands.apply ? [{ key: "apply", label: retry ? "다시 시도" : chip.dev ? "동기화" : "업데이트", title: chip.release ? "게시된 릴리스로 전체 설치를 전환하고 서비스를 재시작합니다" : chip.dev ? "표시된 버전을 검사하고 적용한 다음 정상 작동을 확인합니다" : "채널을 당겨오고, 필요한 의존성을 설치하고, 콘솔을 빌드합니다. 실행 중인 프로세스는 그대로 둡니다", run: commands.apply }] : []),
    ...(commands.now ? [{ key: "now", label: chip.dev ? retry ? "다시 시도" : "동기화" : prepared ? "지금 적용" : "지금 재시작", title: "현재 checkout으로 재시작합니다", run: commands.now }] : []),
    ...(commands.after ? [{ key: "after", label: prepared ? "작업 종료 후 적용" : "작업 종료 후 재시작", title: "작업 중인 Ticket과 Main의 압축이 끝나면 재시작합니다", run: commands.after }] : []),
    ...(commands.cancel ? [{ key: "cancel", label: "나중에", title: "준비된 업데이트를 그만두고 지금 코드로 계속 실행합니다", run: commands.cancel }] : []),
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
      {presses.length === 0 ? null : (
        <section className="update-actions flex flex-wrap gap-2">
          {presses.map((entry) => (
            <button
              key={entry.key}
              type="button"
              className={cx("update-action rounded-sm border border-solid border-soft px-2 text-xs leading-auto", (chip.dev && entry.key !== "cancel") || (prepared && entry.key === "now") || (retry && entry.key === "apply") ? "bg-brand text-on-brand" : "text-ink")}
              title={entry.title}
              onClick={entry.run}
            >
              {entry.label}
            </button>
          ))}
        </section>
      )}
      {chip.checked && <span className="update-checked text-mute">{chip.checked}</span>}
    </div>
  );
}

/** A lazy view may suspend or fail. Keep the same tab and displayed commands in either case. */
export class UpdateSlot extends Component<UpdateViewProps & { readonly view?: ComponentType<UpdateViewProps> }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    const { view: View, ...props } = this.props;
    if (this.state.failed) return View ? <BuiltIn {...props} /> : null;
    if (!View) return <BuiltIn {...props} />;
    return <Suspense fallback={<BuiltIn {...props} />}><View {...props} /></Suspense>;
  }
}
