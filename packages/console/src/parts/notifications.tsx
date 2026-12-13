// Notification preferences and explicit enrollment of the current browser.
import { useState } from "react";

/** Editable settings only. Subscription material goes directly to the running extension. */
export type Preferences = Record<string, boolean | string | number>;
const switches = [
  ["browser", "브라우저 푸시", true], ["mac", "호스트 Mac", false],
  ["question", "질문", true], ["blocked", "답변 대기", true], ["ready", "완료", true], ["failed", "실패·중단", true],
  ["scheduled", "예약 실행", false], ["update", "업데이트 가능", false], ["resources", "메모리 경고", false],
] as const;

async function register(id: string, remove: boolean): Promise<string> {
  if (!window.isSecureContext || !("serviceWorker" in navigator) || !("Notification" in window) || !("PushManager" in window)) {
    return "HTTPS에서 푸시를 지원하는 브라우저로 여세요. iPhone은 홈 화면에 추가한 뒤 실행하세요.";
  }
  if (!remove && await Notification.requestPermission() !== "granted") return "알림 권한이 없습니다. 브라우저의 사이트 설정에서 알림을 허용하세요.";
  const url = `/webhooks/${encodeURIComponent(id)}/devices`;
  const headers = { "x-pivot-device": "1" };
  const retry = "등록 정보를 저장할 수 없습니다. 설정 적용 후 다시 시도하세요.";
  await navigator.serviceWorker.register("/push.js");
  const { pushManager } = await navigator.serviceWorker.ready;
  let subscription = await pushManager.getSubscription();
  if (remove && !subscription) return "등록된 기기가 아닙니다.";
  if (!remove) {
    const response = await fetch(url, { headers, cache: "no-store" });
    if (!response.ok) return retry;
    const { publicKey } = await response.json();
    const bytes = Uint8Array.from(atob(publicKey.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
    if (subscription && String(new Uint8Array(subscription.options.applicationServerKey ?? [])) !== String(bytes)) {
      await subscription.unsubscribe();
      subscription = null;
    }
    subscription ??= await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
  }
  const response = await fetch(remove ? `${url}?remove=1` : url, { method: "POST", headers, body: JSON.stringify(subscription) });
  if (!response.ok) return retry;
  if (remove) await subscription?.unsubscribe();
  return remove ? "이 기기 등록을 해제했습니다." : "이 기기로 알림을 받습니다.";
}

/** Separate device permission from saving host-wide settings. */
export function Notifications({ id, saved, save, busy }: { id: string; saved: Preferences; save: (value: Preferences) => void; busy: boolean }) {
  const [value, setValue] = useState(saved);
  const [note, setNote] = useState("");
  const [pending, setPending] = useState(false);
  const button = "rounded-sm border border-soft bg-paper px-3 py-2 text-ink";
  async function device(remove: boolean) {
    setPending(true);
    try {
      setNote(await register(id, remove));
    } catch {
      setNote("푸시 연결에 실패했습니다. 브라우저 권한과 네트워크를 확인하세요.");
    } finally {
      setPending(false);
    }
  }
  return (
    <fieldset disabled={busy || pending} className="mb-4 grid min-w-0 gap-3 rounded-sm border border-hair p-3 text-sm text-ink">
      <legend>기기 알림</legend>
      <div className="grid grid-cols-2 gap-3">
        {switches.map(([key, name, fallback]) => (
          <label key={key} className="flex items-center gap-2"><input type="checkbox" checked={Boolean(value[key] ?? fallback)} onChange={(event) => setValue({ ...value, [key]: event.currentTarget.checked })} />{name}</label>
        ))}
      </div>
      {value.resources && <label>메모리 기준 (%) <input className="w-20 border border-soft" type="number" min={1} max={100} value={Number(value.memoryPercent ?? 90)} onChange={(event) => setValue({ ...value, memoryPercent: Number(event.currentTarget.value) })} /></label>}
      <label className="grid gap-1">방해 금지 시간 (Pivot 시간대, 비우면 해제)
        <input className="min-w-0 rounded-sm border border-soft bg-paper p-2 phone:text-[16px]" placeholder="22:00-07:00" value={String(value.quiet ?? "")} onChange={(event) => setValue({ ...value, quiet: event.currentTarget.value })} />
      </label>
      <button type="button" className={button} onClick={() => save(value)}>알림 설정 저장</button>
      {saved.browser !== false && <>
        <p className="text-mute">설정이 적용되면 푸시를 받을 기기마다 등록하세요. iPhone은 홈 화면에서 실행하세요.</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={button} onClick={() => void device(false)}>이 기기 등록</button>
          <button type="button" className={button} onClick={() => void device(true)}>등록 해제</button>
        </div>
      </>}
      {note && <p role="status">{note}</p>}
    </fieldset>
  );
}
