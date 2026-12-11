// A job is a command that outlived the tool call that started it, so without this list nothing on the page would show
// that it runs (`.scratch/main-never-blocks/issues/02`, "Seen").
import { useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { cx } from "../lib/cx.ts";
import { useConsole } from "../lib/console.tsx";
import { message } from "../state/actions/context.ts";
import { panelStyles, type PanelSectionProps, type Refresh } from "./panel-section.ts";

interface Job {
  readonly id: string;
  readonly command: string;
  readonly owner: { readonly kind: "main" } | { readonly kind: "ticket"; readonly ticketId: string };
  readonly state:
    | { readonly kind: "running" }
    | { readonly kind: "finished"; readonly exitCode: number }
    | { readonly kind: "killed"; readonly reason: string }
    | { readonly kind: "lost" };
  readonly startedAtMs: number;
  readonly out: string;
}

function age(startedAtMs: number, now: number) {
  const seconds = Math.max(0, Math.round((now - startedAtMs) / 1000));
  if (seconds < 60) return `${seconds}초`;
  if (seconds < 3600) return `${Math.round(seconds / 60)}분`;
  return `${Math.round(seconds / 3600).toLocaleString("ko-KR")}시간`;
}

function stateOf(job: Job) {
  if (job.state.kind === "running") return "실행 중";
  if (job.state.kind === "finished") return `종료 코드 ${job.state.exitCode.toLocaleString("ko-KR")}`;
  if (job.state.kind === "killed") return `강제 종료: ${job.state.reason}`;
  return "유실";
}

/** The job list as a body tab: one read when the tab opens, and the list the Jobs section draws. */
export function JobsPane() {
  const { actions } = useConsole();
  const refresh = useRef<Refresh>(null);
  useLayoutEffect(() => {
    void refresh.current?.();
  }, []);
  return (
    <div className="jobs-pane min-h-0 flex-1 overflow-y-auto px-4 py-3">
      <Jobs api={actions.request} announce={actions.announce} ref={refresh} />
    </div>
  );
}

export function Jobs({ api, announce, ref }: PanelSectionProps) {
  const [items, setItems] = useState<readonly Job[]>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string>();

  async function refresh() {
    try {
      setItems((await api<{ items: readonly Job[] }>("/api/jobs")).items);
      setError("");
    } catch (failure) {
      setError(message(failure));
      setItems((previous) => previous ?? []);
    }
  }
  useImperativeHandle(ref, () => refresh);

  async function kill(id: string) {
    setBusy(id);
    setError("");
    try {
      await api(`/api/jobs/${encodeURIComponent(id)}/kill`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      announce?.(`${id} 작업을 강제 종료했습니다`);
    } catch (failure) {
      setError(`${id}: ${message(failure)}`);
    }
    setBusy(undefined);
    await refresh();
  }

  if (items === undefined) return null;
  const now = Date.now();
  return (
    <>
      <p className={panelStyles.lead}>도구 호출이 끝난 뒤에도 실행 중인 명령입니다. Main에서 시작한 작업은 별도 Ticket으로 옮겨집니다.</p>
      {error && <p className={panelStyles.error}>{error}</p>}
      {items.length === 0 && <p className={panelStyles.note}>작업이 없습니다</p>}
      {items.map((job) => {
        const running = job.state.kind === "running";
        const owner = job.owner.kind === "main" ? "Main" : `Ticket ${job.owner.ticketId}`;
        return (
          <div key={job.id} className={cx("job-row items-center gap-3", panelStyles.row, !running && "off")}>
            <div className={cx("job-name flex-col gap-0", panelStyles.name, !running && "opacity-70")}>
              <span className={`job-id ${panelStyles.id}`}>{job.id}</span>
              <span className={`job-command ${panelStyles.id}`}>{job.command}</span>
              <span className={`job-meta ${panelStyles.meta}`}>{`${owner} · ${stateOf(job)} · ${age(job.startedAtMs, now)} · ${job.out}`}</span>
            </div>
            {running && (
              <button type="button" className="job-kill shrink-0 rounded-sm border border-solid border-soft px-2 text-xs text-ink disabled:opacity-60" disabled={busy !== undefined} onClick={() => void kill(job.id)}>
                강제 종료
              </button>
            )}
          </div>
        );
      })}
    </>
  );
}
