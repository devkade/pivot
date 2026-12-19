// Preferences for the host and enrollment of the current browser have separate lifetimes.
import { useEffect, useState } from "react";
import { Icon } from "./icons.tsx";

/** Only settings shared across devices go into the settings file. */
export type Preferences = Record<string, boolean | string | number>;
const events = [
  ["question", "새 질문", true], ["blocked", "답변 대기", true], ["ready", "작업 완료", true], ["failed", "실패·중단", true],
  ["scheduled", "예약 실행", false], ["update", "업데이트 가능", false], ["resources", "메모리 경고", false],
] as const;

const defaults: Preferences = {
  browser: true, mac: false, quiet: "", memoryPercent: 90,
  ...Object.fromEntries(events.map(([key, , checked]) => [key, checked])),
};

const headers = { "x-pivot-device": "1" };
const devicesUrl = (id: string) => `/webhooks/${encodeURIComponent(id)}/devices`;
const unconfirmed = "등록을 확인할 수 없습니다. 이 기기를 다시 등록하세요.";

async function register(id: string, remove: boolean): Promise<{ message: string; registered?: boolean }> {
  if (!window.isSecureContext || !("serviceWorker" in navigator) || !("Notification" in window) || !("PushManager" in window)) {
    return { message: "HTTPS에서 푸시를 지원하는 브라우저로 여세요. iPhone은 홈 화면에 추가한 뒤 실행하세요." };
  }
  if (!remove && await Notification.requestPermission() !== "granted") return { message: "알림 권한이 없습니다. 브라우저의 사이트 설정에서 알림을 허용하세요." };
  const url = devicesUrl(id);
  const retry = "등록 정보를 저장할 수 없습니다. 설정 적용 후 다시 시도하세요.";
  await navigator.serviceWorker.register("/push.js");
  const { pushManager } = await navigator.serviceWorker.ready;
  let subscription = await pushManager.getSubscription();
  if (remove && !subscription) return { message: "등록된 기기가 아닙니다.", registered: false };
  if (!remove) {
    const response = await fetch(url, { headers, cache: "no-store" });
    if (!response.ok) return { message: retry };
    const { publicKey } = await response.json();
    const bytes = Uint8Array.from(atob(publicKey.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
    if (subscription && String(new Uint8Array(subscription.options.applicationServerKey ?? [])) !== String(bytes)) {
      await subscription.unsubscribe();
      subscription = null;
    }
    subscription ??= await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
  }
  const response = await fetch(remove ? `${url}?remove=1` : url, { method: "POST", headers, body: JSON.stringify(subscription) });
  if (!response.ok) return { message: retry };
  if (remove) await subscription?.unsubscribe();
  return { registered: !remove, message: remove ? "이 기기 등록을 해제했습니다." : "이 기기로 알림을 받습니다." };
}
function Device({ id, available }: { id: string; available: boolean }) {
  const [registered, setRegistered] = useState(false);
  const [pending, setPending] = useState(true);
  const [note, setNote] = useState("");
  useEffect(() => {
    let live = true;
    async function restore() {
      try {
        const worker = await navigator.serviceWorker?.getRegistration("/");
        const subscription = await worker?.pushManager?.getSubscription();
        if (!live || !subscription) return;
        const response = await fetch(`${devicesUrl(id)}?check=1`, {
          method: "POST", headers, body: JSON.stringify({ subscription }),
        });
        const confirmed = response.ok && (await response.json()).registered === true;
        if (!live) return;
        setRegistered(confirmed);
        if (!confirmed) setNote(unconfirmed);
      } catch {
        if (live) setNote(unconfirmed);
      } finally {
        if (live) setPending(false);
      }
    }
    void restore();
    return () => { live = false; };
  }, [id]);
  async function device(remove: boolean) {
    setPending(true);
    try {
      const result = await register(id, remove);
      setNote(result.message);
      if (result.registered !== undefined) setRegistered(result.registered);
    } catch {
      setNote("푸시 연결에 실패했습니다. 브라우저 권한과 네트워크를 확인하세요.");
    } finally {
      setPending(false);
    }
  }
  return (
    <div className="mb-2 ml-6 text-xs text-mute">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <button type="button" disabled={pending || !available} className="rounded-md border border-soft bg-paper px-3 py-1 font-semibold text-brand hover:bg-block disabled:opacity-60" onClick={() => void device(false)}>
          {pending ? "처리 중…" : registered ? "다시 등록" : "이 기기 등록"}
        </button>
        {registered && <button type="button" disabled={pending} className="hover:underline" onClick={() => void device(true)}>등록 해제</button>}
      </div>
      {note ? <p role="status" className="mb-0 mt-2">{note}</p> : <p className="mb-0 mt-2">{!available ? "설정을 저장하고 적용한 뒤 등록하세요." : registered ? "이 브라우저에 푸시 구독이 있습니다." : "iPhone은 홈 화면에 추가한 뒤 등록하세요."}</p>}
    </div>
  );
}

function Toggle({ name, checked, change, icon }: { name: string; checked: boolean; change: (on: boolean) => void; icon: "moon" | "browser" | "monitor" }) {
  return (
    <label className="relative flex min-h-10 cursor-pointer items-center gap-2 phone:min-h-11">
      <Icon name={icon} size={16} />
      <span className="flex-1 font-medium">{name}</span>
      <input type="checkbox" className="peer absolute inset-0 m-0 size-full cursor-pointer opacity-0" checked={checked} onChange={(event) => change(event.currentTarget.checked)} />
      <span className="pointer-events-none flex h-5 w-8 items-center rounded-full bg-soft after:ml-1 after:size-3 after:rounded-full after:bg-paper after:transition-transform after:content-[''] peer-checked:bg-brand peer-checked:after:translate-x-3 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-focus" />
    </label>
  );
}

/** Separate device permission from saving host-wide settings. */
export function Notifications({ id, saved, save, busy }: { id: string; saved: Preferences; save: (value: Preferences) => void; busy: boolean }) {
  const [value, setValue] = useState(saved);
  const [times, setTimes] = useState(String(saved.quiet || "22:00-07:00").split("-"));
  const set = (key: string, next: boolean | string | number) => setValue({ ...value, [key]: next });
  const enabled = (key: string, fallback: boolean) => Boolean(value[key] ?? fallback);
  const browser = enabled("browser", true);
  const patch = Object.fromEntries(Object.entries(value).filter(([key, next]) => next !== (saved[key] ?? defaults[key])));
  const dirty = Object.keys(patch).length > 0;
  const invalidTime = Boolean(value.quiet && (!times[0] || !times[1] || times[0] === times[1]));
  const percent = Number(value.memoryPercent ?? defaults.memoryPercent);
  const invalidMemory = !Number.isInteger(percent) || percent < 1 || percent > 100;
  const field = "rounded-md border border-soft bg-paper px-2 py-1 text-sm tabular-nums text-ink phone:text-[16px]";
  return (
    <fieldset aria-label="기기 알림" disabled={busy} className="mx-0 mt-0 mb-3 min-w-0 rounded-b-lg border border-t-0 border-hair bg-paper p-0 text-sm text-ink">
      <div className="grid desktop:grid-cols-2">
        <div className="min-w-0 p-4 desktop:border-r desktop:border-hair">
          <strong className="text-xs font-semibold text-mute">알림 받을 기기</strong>
          <Toggle icon="browser" name="브라우저 푸시" checked={browser} change={(on) => set("browser", on)} />
          {browser && <Device id={id} available={saved.browser !== false} />}
          <Toggle icon="monitor" name="호스트 Mac" checked={enabled("mac", false)} change={(on) => set("mac", on)} />
          <div className="mt-2 border-t border-hair pt-2">
            <Toggle icon="moon" name="방해 금지 시간" checked={Boolean(value.quiet)} change={(on) => set("quiet", on ? times.join("-") : "")} />
            {Boolean(value.quiet) && <>
              <div className="grid grid-cols-2 gap-2 max-[360px]:grid-cols-1">
                {times.map((time, index) => <label key={index === 0 ? "start" : "end"} className="grid min-w-0 gap-1 text-xs text-mute max-[360px]:grid-cols-[40px_1fr] max-[360px]:items-center">
                  {index === 0 ? "시작" : "종료"}
                  <input aria-label={index === 0 ? "방해 금지 시작" : "방해 금지 종료"} type="time" className={field} value={time} onChange={(event) => {
                    const next = [...times];
                    next[index] = event.currentTarget.value;
                    setTimes(next);
                    set("quiet", next.join("-"));
                  }} />
                </label>)}
              </div>
              <div className="mt-1 text-xs text-mute">{invalidTime ? "시작과 종료를 다르게 지정하세요." : (times[0] ?? "") > (times[1] ?? "") ? "다음 날 종료 · Pivot 시간대 기준" : "Pivot 시간대 기준"}</div>
            </>}
          </div>
        </div>
        <div className="min-w-0 p-4 phone:border-t phone:border-hair">
          <strong className="text-xs font-semibold text-mute">알림 받을 활동</strong>
          <div className="mt-1 grid grid-cols-2 gap-x-2">
            {events.map(([key, name, fallback]) => (
              <label key={key} className="relative flex min-h-10 cursor-pointer items-center gap-2 phone:min-h-11">
                <input type="checkbox" className="peer absolute inset-0 m-0 size-full cursor-pointer opacity-0" checked={enabled(key, fallback)} onChange={(event) => {
                  const checked = event.currentTarget.checked;
                  if (key === "resources" && !checked && invalidMemory) setValue({ ...value, resources: false, memoryPercent: saved.memoryPercent ?? 90 });
                  else set(key, checked);
                }} />
                <span className="pointer-events-none grid size-4 shrink-0 place-items-center rounded-sm border border-line text-transparent peer-checked:border-brand peer-checked:bg-brand peer-checked:text-on-brand peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-focus"><Icon name="check" size={14} /></span>
                {name}
              </label>
            ))}
            {value.resources && <label className="flex items-center gap-1"><input aria-label="메모리 기준 (%)" className={`${field} w-16`} type="number" min={1} max={100} value={value.memoryPercent === "" ? "" : percent} onChange={(event) => set("memoryPercent", event.currentTarget.value ? Number(event.currentTarget.value) : "")} />%</label>}
          </div>
        </div>
      </div>
      <div className="flex items-center justify-between gap-3 rounded-b-lg border-t border-hair bg-page px-4 py-3">
        <span className="text-xs text-mute">{invalidMemory ? "메모리 기준은 1~100 사이의 정수로 입력하세요." : !browser && !value.mac ? "알림 받을 기기가 없습니다." : "알림에 작업 내용은 표시하지 않습니다."}</span>
        <button type="button" disabled={!dirty || invalidTime || invalidMemory || busy} className="shrink-0 rounded-md bg-brand px-4 py-2 font-semibold text-on-brand disabled:bg-block disabled:text-mute" onClick={() => save(patch)}>설정 저장</button>
      </div>
    </fieldset>
  );
}
