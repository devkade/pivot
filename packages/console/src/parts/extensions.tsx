// A change is written after the boot's own check and applies when the supervisor's new process opens.
import { useImperativeHandle, useState } from "react";
import type { Slot } from "@pivot/extension-api/browser";
import type { EntryWeb } from "../state/types.ts";
import { Slots } from "./slots.tsx";
import { Icon } from "./icons.tsx";
import { Notifications, type Preferences } from "./notifications.tsx";
import { cx } from "../lib/cx.ts";
import { message } from "../state/actions/context.ts";
import { panelStyles, type PanelSectionProps } from "./panel-section.ts";

const SCOPE_LABELS: Readonly<Record<string, string>> = { both: "둘 다", main: "Main", executor: "Executor" };
const APPLIED: Readonly<Record<string, string>> = {
  swapping: "저장했습니다. 감독 프로세스에 새 프로세스 시작을 요청했습니다. 새 프로세스가 시작되면 적용됩니다.",
  restart: "저장했습니다. 이 Pivot을 관리하는 감독 프로세스가 없어 다음 시작 시 적용됩니다.",
  unchanged: "이미 같은 설정이라 변경하지 않았습니다.",
};

interface Entry {
  readonly web?: EntryWeb<Slot>;
  readonly id: string;
  readonly package: string;
  readonly enabled: boolean;
  readonly scope?: string;
  readonly scopes: readonly string[];
  readonly builtin: boolean;
  readonly setup?: "messenger" | "notify" | "notifications" | "empty";
  readonly preferences?: Preferences;
  readonly channels?: readonly string[];
}

interface EntryChange {
  readonly preferences?: Preferences;
  readonly notify?: string;
  readonly enabled?: boolean;
  readonly scope?: string;
}

function ExtensionRow({ item, busy, change }: { readonly item: Entry; readonly busy: boolean; readonly change: (id: string, body: EntryChange) => Promise<void> }) {
  const [selected, setSelected] = useState("");
  const channels = item.channels ?? [];
  const notify = channels.length === 1 ? channels[0] : channels.find((id) => id === selected);
  const devices = item.setup === "notifications";
  const needsSetup = item.setup === "messenger" || (item.setup === "notify" && !notify);
  return (
    <div className={cx("ext-row items-center gap-3", panelStyles.row, devices && "!rounded-lg !p-4", devices && item.enabled && "!mb-0 !rounded-b-none", item.scopes.length > 0 && "phone:flex-col phone:items-stretch", !item.enabled && "off")}>
      {devices && <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-block text-ink"><Icon name="bell" size={22} /></span>}
      <div className={cx("ext-name flex-1 flex-col gap-1", panelStyles.name)}>
        {devices && <strong className="text-base font-semibold">기기 알림</strong>}
        <span className={`ext-id ${devices ? panelStyles.meta : panelStyles.id}`}>{item.id}{devices && <span className="max-[360px]:hidden"> · 브라우저 및 Mac</span>}</span>
        {!devices && <span className={`ext-package ${panelStyles.meta}`}>{item.builtin ? `${item.package} · 내장` : item.package}</span>}
        {item.setup === "messenger" && (
          <span className="text-xs text-mute wrap-anywhere">
            등록된 Discord 봇으로 서버와 채널을 먼저 설정하세요. <code>pnpm --filter @pivot/host run setup {item.id} --package {item.package}</code>
          </span>
        )}
        {item.setup === "notify" && (channels.length === 0 ? (
          <span className="text-xs text-mute">{item.channels === undefined
            ? "확장 설정 오류로 알림 대상을 확인할 수 없습니다. 기존 확장의 연결을 확인하세요."
            : "알림을 받을 메신저를 먼저 설정하고 켜세요."}</span>
        ) : (
          <label className="flex items-center gap-2 text-xs text-mute">
            알림 대상
            <select className="min-w-0 rounded-sm border border-soft bg-paper p-1 text-ink phone:text-[16px]" aria-label={`${item.id} 알림 대상`} disabled={busy} value={notify ?? ""} onChange={(event) => setSelected(event.currentTarget.value)}>
              {channels.length > 1 && <option value="">메신저 선택</option>}
              {channels.map((id) => <option key={id} value={id}>{id}</option>)}
            </select>
          </label>
        ))}
      </div>
      <div className={cx(panelStyles.controls, "justify-end")}>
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
            disabled={busy || needsSetup}
            aria-label={`${item.id} 켜기`}
            onChange={(event) => void change(item.id, { enabled: event.currentTarget.checked, ...(notify ? { notify } : {}) })}
          />
          <span className="ext-switch pointer-events-none absolute inset-x-1 top-1/2 -mt-2.5 h-5 rounded-lg bg-soft transition-[background-color] duration-150 ease-[ease] after:absolute after:top-1 after:left-1 after:size-3 after:rounded-full after:bg-paper after:transition-transform after:duration-150 after:ease-[ease] after:content-[''] peer-checked:bg-brand peer-checked:after:transform-[translateX(calc(max(40px,var(--target))_-_28px))] peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-focus" />
        </label>
      </div>
    </div>
  );
}

export function Extensions({ api, announce, ref }: PanelSectionProps) {
  const [items, setItems] = useState<readonly Entry[]>();
  const [feedback, setFeedback] = useState<{ id: string; message: string; failed: boolean }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string>();

  function reportChange(id: string, text: string, failed: boolean) {
    setFeedback({ id, message: text, failed });
    announce?.(`${id}: ${text}`);
  }

  async function change(id: string, body: EntryChange) {
    setBusy(id);
    setError("");
    setFeedback(undefined);
    try {
      const result = await api<{ entry: Entry; applied: string }>(`/api/entries/${encodeURIComponent(id)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      setItems((previous) => previous?.map((item) => (item.id === id ? result.entry : item)));
      const applied = result.entry.setup === "notifications" && result.applied === "restart" ? "다음 시작 시 적용됩니다." : APPLIED[result.applied] ?? result.applied;
      reportChange(id, applied, false);
      if (body.enabled !== undefined) await refresh();
    } catch (failure) {
      reportChange(id, message(failure), true);
    }
    setBusy(undefined);
  }

  async function refresh() {
    try {
      const { items: fresh } = await api<{ items: readonly Entry[] }>("/api/entries");
      // Saving a previously implicit entry moves it into the file. Keep its switch under the person's pointer.
      setItems((previous) => {
        const order = new Map(previous?.map((item, index) => [item.id, index]));
        return [...fresh].sort((a, b) => (order.get(a.id) ?? fresh.length) - (order.get(b.id) ?? fresh.length));
      });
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
      {error && <p className={panelStyles.error}>{error}</p>}
      {items.map((item) => (
        <div key={item.id}>
          <ExtensionRow item={item} busy={busy !== undefined} change={change} />
          <Slots item={item} api={api} />
          {item.setup === "notifications" && item.enabled && (
            <Notifications key={JSON.stringify(item.preferences)} id={item.id} saved={item.preferences ?? {}} busy={busy !== undefined} save={(preferences) => void change(item.id, { preferences })} />
          )}
          {feedback?.id === item.id && (
            <p className={feedback.failed ? panelStyles.error : item.setup === "notifications" ? "ext-note mx-0 mt-0 mb-3 text-xs text-mute" : panelStyles.note}>
              {item.setup !== "notifications" && `${item.id}: `}{feedback.message}
            </p>
          )}
        </div>
      ))}
    </>
  );
}
