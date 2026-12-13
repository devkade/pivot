// Instance usage lives above the workspace, separate from the composer’s conversation totals.
import { useEffect, useRef, useState } from "react";
import { useStore } from "../lib/hooks.ts";

interface Sample {
  at: number;
  elapsedMs: number;
  machine: { cpu: number | null; cores: number; usedBytes: number; totalBytes: number };
  process: { cpu: number; rssBytes: number };
}
interface Models {
  from: string;
  through: string;
  at: number;
  limited: boolean;
  items: {
    role: "main" | "executor" | null;
    provider: string | null;
    model: string | null;
    calls: number | null;
    input: number | null;
    output: number | null;
    cacheRead: number | null;
    cacheWrite: number | null;
    cost: number | null;
  }[];
}

function useUsage<T>(path: string, repeat = false) {
  const { actions } = useStore();
  const [result, setResult] = useState<T | "failed">();
  const retry = useRef<() => void>(() => {});
  useEffect(() => {
    let timer: number | undefined;
    let active: AbortController | undefined;
    async function read() {
      const controller = new AbortController();
      active = controller;
      try {
        const value = await actions.request<T>(path, { signal: controller.signal, cache: "no-store" });
        if (!controller.signal.aborted) setResult(value);
      } catch {
        if (!controller.signal.aborted) setResult("failed");
      }
      if (repeat && !controller.signal.aborted) timer = window.setTimeout(read, 4000);
    }
    function stop() {
      active?.abort();
      window.clearTimeout(timer);
    }
    function resume() {
      stop();
      if (!document.hidden) void read();
    }
    retry.current = resume;
    resume();
    document.addEventListener("visibilitychange", resume);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", resume);
    };
  }, [actions, path, repeat]);
  return { result, retry: () => retry.current() };
}

const button = "rounded-sm border border-soft px-3 py-1.5 text-sm text-ink hover:bg-block";
const card = "rounded-lg border border-hair bg-paper p-4";
const note = "text-xs leading-relaxed text-mute";
const time = (at: number) => new Date(at).toLocaleTimeString("ko-KR");
const percent = (value: number | null) => value === null ? "—" : `${value.toFixed(1)}%`;
const gib = (bytes: number) => `${(bytes / 2 ** 30).toFixed(2)} GiB`;

function Metric({ label, value, fill }: { label: string; value: string; fill?: number | null }) {
  return <div className="min-w-0">
    <dt className={note}>{label}</dt>
    <dd className="m-0 mt-1 text-lg font-semibold tabular-nums [overflow-wrap:anywhere]">{value}</dd>
    {fill != null && <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-block"><div className="h-full rounded-full bg-brand" style={{ width: `${fill}%` }} /></div>}
  </div>;
}

function Host() {
  const { result } = useUsage<Sample>("/api/usage/host", true);
  if (!result || result === "failed") return <p role="status">{result ? "측정할 수 없습니다. 잠시 후 다시 시도합니다." : "CPU 사용률 측정 중…"}</p>;
  const { machine, process, elapsedMs, at } = result;
  return <>
    <p className={note}>마지막 측정 {time(at)} · 약 5초마다 갱신 · CPU는 최근 {(elapsedMs / 1000).toFixed(1)}초 평균</p>
    <section className={card}>
      <h2 className="mb-4 text-base font-semibold">머신 전체</h2>
      <dl className="grid gap-5 sm:grid-cols-2">
        <Metric label={`CPU · 논리 코어 ${machine.cores || "—"}개 합산 기준`} value={percent(machine.cpu)} fill={machine.cpu} />
        <Metric label="메모리 · 사용 / 전체" value={`${gib(machine.usedBytes)} / ${gib(machine.totalBytes)}`} fill={100 * machine.usedBytes / machine.totalBytes} />
      </dl>
      <p className={`${note} mt-4`}>모든 코어가 바쁘면 100%입니다. 사용 메모리는 전체에서 여유 메모리를 뺀 값입니다.</p>
    </section>
    <section className={card}>
      <h2 className="mb-4 text-base font-semibold">Pivot 호스트 프로세스</h2>
      <dl className="grid grid-cols-2 gap-3">
        <Metric label="CPU · 코어 1개 기준" value={percent(process.cpu)} />
        <Metric label="상주 메모리 · RSS" value={`${(process.rssBytes / 2 ** 20).toFixed(1)} MiB`} />
      </dl>
      <p className={`${note} mt-4`}>자식 프로세스는 제외합니다. 여러 코어를 쓰면 CPU가 100%를 넘을 수 있습니다.</p>
    </section>
    <p className={note}>— 측정 불가 · 메모리는 측정 종료 시점의 값입니다.</p>
  </>;
}

const count = (n: number | null) => n?.toLocaleString("ko-KR") ?? "—";
const usd = (n: number | null) => n === null ? "—" : n > 0 && n < 0.0001 ? "< $0.0001" : `$${n.toFixed(4)}`;

function ModelRows({ days, role }: { days: number; role: string }) {
  const { result, retry } = useUsage<Models>(`/api/usage/models?days=${days}`);
  if (!result) return <p role="status">사용량 조회 중…</p>;
  if (result === "failed") return <p role="alert">사용량을 불러오지 못했습니다. <button type="button" className={button} onClick={retry}>다시 시도</button></p>;
  const items = result.items.filter(item => !role || item.role === role);
  return <>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className={note}>{result.from} ~ {result.through} (UTC) · 현지 조회 {time(result.at)}</p>
      <button type="button" className={button} onClick={retry}>새로고침</button>
    </div>
    <p className={note}>기록된 호출(폴링 포함)과 토큰 합계입니다. 비용은 모델 단가로 추정한 USD 금액이며 실제 청구액과 다를 수 있습니다. — 기록 누락 또는 불완전 · 0은 기록된 값입니다.</p>
    {result.limited ? <p role="alert">조회 한도를 초과했습니다. 더 짧은 기간을 선택하세요.</p> : items.length === 0 && <p>조건에 맞는 사용 기록이 없습니다.</p>}
    {items.map(row => <section key={JSON.stringify([row.provider, row.model, row.role])} className={card}>
      <div className="mb-4 flex items-center justify-between gap-2">
        <h2 className="min-w-0 text-base font-semibold [overflow-wrap:anywhere]"><span className="font-normal text-mute">{row.provider ?? "—"} / </span>{row.model ?? "—"}</h2>
        <span className="shrink-0 rounded-sm bg-block px-2 py-1 text-xs">{row.role === "main" ? "Main" : row.role === "executor" ? "Executor" : "역할 미상"}</span>
      </div>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Metric label="호출 수" value={count(row.calls)} />
        <Metric label="입력 토큰" value={count(row.input)} />
        <Metric label="출력 토큰" value={count(row.output)} />
        <Metric label="캐시 읽기" value={count(row.cacheRead)} />
        <Metric label="캐시 쓰기" value={count(row.cacheWrite)} />
        <Metric label="추정 비용" value={usd(row.cost)} />
      </dl>
    </section>)}
  </>;
}

function ModelsTab() {
  const [days, setDays] = useState(7);
  const [role, setRole] = useState("");
  return <>
    <div className="flex flex-wrap gap-3">
      <select aria-label="기간" className={`${button} bg-paper`} value={days} onChange={event => setDays(Number(event.target.value))}>
        <option value={1}>오늘</option><option value={7}>최근 7일</option><option value={30}>최근 30일</option>
      </select>
      <select aria-label="역할" className={`${button} bg-paper`} value={role} onChange={event => setRole(event.target.value)}>
        <option value="">전체 역할</option><option value="main">Main</option><option value="executor">Executor</option>
      </select>
    </div>
    <ModelRows key={days} days={days} role={role} />
  </>;
}

/** Mounts only the active tab so hidden panels stop sampling. */
export function UsagePage({ shell }: { shell: "desktop" | "phone" }) {
  const { actions } = useStore();
  const [tab, setTab] = useState("호스트 자원");
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const opener = document.activeElement;
    back.current?.focus();
    return () => { if (opener instanceof HTMLElement) opener.focus(); };
  }, []);
  return <div data-shell={shell} className="usage-page fixed inset-0 z-70 flex flex-col bg-paper text-ink" role="dialog" aria-modal="true" aria-label="사용량">
    <header className="flex min-h-12 items-center gap-3 border-b border-hair bg-chrome px-4">
      <button ref={back} type="button" className="rounded-sm px-2 text-sm text-mute hover:bg-block" onClick={() => actions.setPage(undefined)}>← 돌아가기</button>
      <h1 className="text-sm font-semibold">사용량</h1>
    </header>
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[940px] flex-col gap-4 px-4 py-6">
        <div className="flex gap-5 border-b border-hair">
          {["호스트 자원", "AI 모델"].map(name => <button key={name} type="button" aria-pressed={tab === name} className="border-b-2 border-transparent px-1 pb-3 text-sm font-semibold text-mute aria-pressed:border-brand aria-pressed:text-brand" onClick={() => setTab(name)}>{name}</button>)}
        </div>
        {tab === "호스트 자원" ? <Host /> : <ModelsTab />}
      </div>
    </div>
  </div>;
}
