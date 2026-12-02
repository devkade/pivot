// A change is written after the boot's own check and applies when the supervisor's new process opens.
import { useImperativeHandle, useState } from "react";
import { cx } from "../lib/cx.ts";
import { message } from "../state/actions/context.ts";
import type { PanelSectionProps } from "./panels.tsx";

const SCOPE_LABELS: Readonly<Record<string, string>> = { both: "둘 다", main: "Main", executor: "Executor" };
const APPLIED: Readonly<Record<string, string>> = {
  swapping: "저장했습니다. 감독 프로세스에 새 프로세스 시작을 요청했습니다. 새 프로세스가 시작되면 적용됩니다.",
  restart: "저장했습니다. 이 Pivot을 관리하는 감독 프로세스가 없어 다음 시작 시 적용됩니다.",
  unchanged: "이미 같은 설정이라 변경하지 않았습니다.",
};

export const panelStyles = {
  lead: "ext-lead mt-2 mb-3 text-mute",
  note: "ext-note mx-0 mt-0 mb-3 text-ok",
  error: "ext-error mx-0 mt-0 mb-3 whitespace-pre-wrap text-error",
  row: "mb-2 flex justify-between rounded-sm border border-solid border-hair bg-paper px-3 py-2",
  name: "flex min-w-0",
  id: "truncate font-mono text-xs leading-auto text-ink",
  meta: "truncate text-xs text-mute",
  controls: "ext-controls flex shrink-0 items-center gap-2",
};

interface Entry {
  readonly id: string;
  readonly package: string;
  readonly enabled: boolean;
  readonly scope?: string;
  readonly scopes: readonly string[];
  readonly builtin: boolean;
}

interface EntryChange {
  readonly enabled?: boolean;
  readonly scope?: string;
}

function ExtensionRow({ item, busy, change }: { readonly item: Entry; readonly busy: boolean; readonly change: (id: string, body: EntryChange) => Promise<void> }) {
  return (
    <div className={cx("ext-row items-center gap-3", panelStyles.row, !item.enabled && "off")}>
      <div className={cx("ext-name flex-col gap-0", panelStyles.name, !item.enabled && "opacity-70")}>
        <span className={`ext-id ${panelStyles.id}`}>{item.id}</span>
        <span className={`ext-package ${panelStyles.meta}`}>{item.builtin ? `${item.package} · 내장` : item.package}</span>
      </div>
      <div className={panelStyles.controls}>
        {item.scopes.length > 0 && (
          <div className="ext-scope inline-flex overflow-hidden rounded-sm border border-solid border-soft" role="radiogroup" aria-label={`${item.id} 적용 대상`}>
            {item.scopes.map((scope) => (
              // biome-ignore lint/a11y/useSemanticElements: Keep the legacy scope radio as a button with the same keyboard behavior.
              <button
                key={scope}
                type="button"
                className={cx("ext-scope-option px-2 text-xs not-first:border-l not-first:border-solid not-first:border-soft disabled:opacity-60", item.scope === scope ? "active bg-block text-ink" : "text-mute")}
                role="radio"
                aria-checked={item.scope === scope}
                disabled={busy || !item.enabled}
                onClick={() => {
                  if (item.scope !== scope) void change(item.id, { scope });
                }}
              >
                {SCOPE_LABELS[scope] ?? scope}
              </button>
            ))}
          </div>
        )}
        {/* The switch is drawn 20 px high inside a target-sized input. */}
        <label className="ext-toggle relative inline-block h-(--target) w-[max(40px,var(--target))]">
          <input
            className="peer absolute inset-0 m-0 size-full cursor-pointer opacity-0 disabled:cursor-default phone:text-[16px]"
            type="checkbox"
            checked={item.enabled}
            disabled={busy}
            aria-label={`${item.id} 켜기`}
            onChange={(event) => void change(item.id, { enabled: event.currentTarget.checked })}
          />
          <span className="ext-switch pointer-events-none absolute inset-x-1 top-1/2 -mt-2.5 h-5 rounded-lg bg-soft transition-[background-color] duration-150 ease-[ease] after:absolute after:top-1 after:left-1 after:size-3 after:rounded-full after:bg-paper after:transition-transform after:duration-150 after:ease-[ease] after:content-[''] peer-checked:bg-ink peer-checked:after:transform-[translateX(calc(max(40px,var(--target))_-_28px))] peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-focus" />
        </label>
      </div>
    </div>
  );
}

export function Extensions({ api, ref }: PanelSectionProps) {
  const [items, setItems] = useState<readonly Entry[]>();
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string>();

  async function change(id: string, body: EntryChange) {
    setBusy(id);
    setError("");
    setNote("");
    try {
      const result = await api<{ entry: Entry; applied: string }>(`/api/entries/${encodeURIComponent(id)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      setItems((previous) => previous?.map((item) => (item.id === id ? result.entry : item)));
      setNote(`${id}: ${APPLIED[result.applied] ?? result.applied}`);
    } catch (failure) {
      setError(`${id}: ${message(failure)}`);
    }
    setBusy(undefined);
  }

  async function refresh() {
    try {
      setItems((await api<{ items: readonly Entry[] }>("/api/entries")).items);
      setError("");
    } catch (failure) {
      setError(message(failure));
      setItems((previous) => previous ?? []);
    }
  }
  useImperativeHandle(ref, () => refresh);

  if (items === undefined) return null;
  return (
    <>
      <p className={panelStyles.lead}>시작할 때와 같은 검사를 거친 뒤 Settings 파일에 저장합니다. 새 프로세스가 시작되면 Main과 Executor에 적용됩니다.</p>
      {note && <p className={panelStyles.note}>{note}</p>}
      {error && <p className={panelStyles.error}>{error}</p>}
      {items.map((item) => <ExtensionRow key={item.id} item={item} busy={busy !== undefined} change={change} />)}
    </>
  );
}
