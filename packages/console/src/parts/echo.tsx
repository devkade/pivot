// What a slash command wrote into its conversation's transcript: /help's list, and /compact's request from the moment it
// is asked for to how it ended, with a Stop while it runs. On this page only; nothing here was sent to anyone.

import type { ReactNode } from "react";
import { useConsole } from "../lib/console.tsx";
import { cx } from "../lib/cx.ts";
import { COMMANDS, costWords } from "../state/commands.ts";
import { thinkingLabel } from "../state/model.ts";
import type { CompactEcho, Echo, SessionEcho, View } from "../state/types.ts";

const MONO = "font-mono text-xs leading-auto";
const BLOCK = "row echo my-2 flex flex-col gap-1 rounded-md border border-solid border-hair px-3 py-2 text-sm";
const TONE = { ok: "text-ok", quiet: "text-mute", error: "text-error" };
const ICON = { ok: "\u2713", quiet: "\u2013", error: "\u2717" };

function Typed({ text }: { readonly text: string }) {
  return <div className={cx("echo-typed whitespace-pre-wrap [word-break:break-word] text-faint", MONO)}>{text}</div>;
}

function HelpEcho({ echo }: { readonly echo: Echo }) {
  return (
    <div className={cx(BLOCK, "echo-help")} data-row-key={echo.id}>
      <Typed text={echo.typed} />
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {COMMANDS.map((command) => (
          <li key={command.name} className="echo-command flex flex-wrap items-baseline gap-x-2">
            <span className={cx("text-ink", MONO)}>{`/${command.name}${command.args === undefined ? "" : ` ${command.args}`}`}</span>
            <span className="text-mute">{command.summary}</span>
          </li>
        ))}
      </ul>
      <div className="text-xs text-mute">입력란 맨 앞에서 /를 치면 명령 목록이 열리고, 명령은 누구에게도 보내지 않습니다.</div>
    </div>
  );
}

function compactLine(view: View, echo: CompactEcho): string {
  const who = view.kind === "main" ? "Main" : "Executor";
  switch (echo.phase) {
    case "starting":
      return `${who} 대화 압축을 요청하는 중…`;
    case "running": {
      const startedAt = echo.last?.startedAt;
      return `${who} 대화를 압축하는 중${startedAt === undefined ? "" : ` (${Math.max(0, Math.round((Date.now() - startedAt) / 1000))}초)`}`;
    }
    case "busy":
      return "이 대화에서 다른 압축이 이미 진행 중입니다";
    case "stopping":
      return "압축을 중단하는 중…";
    default:
      return echo.said ?? "";
  }
}

function CompactEchoRow({ view, echo }: { readonly view: View; readonly echo: CompactEcho }) {
  const { actions } = useConsole();
  const done = echo.phase === "done";
  const tone = done ? (echo.tone ?? "quiet") : echo.phase === "busy" ? "error" : undefined;
  return (
    <div className={cx(BLOCK, "echo-compact")} data-row-key={echo.id} data-phase={echo.phase}>
      <Typed text={echo.typed} />
      <div className="flex flex-wrap items-center gap-2">
        <span className={cx("echo-icon w-4 text-center", tone === undefined ? "inline-block animate-spin-slow text-ink" : TONE[tone])} aria-hidden="true">{tone === undefined ? "\u25cc" : ICON[tone]}</span>
        <span className={cx("echo-said min-w-0 flex-1", tone === "error" ? "text-error" : "text-ink")}>{compactLine(view, echo)}</span>
        {(echo.phase === "running" || echo.phase === "busy") && (
          <button type="button" className="echo-stop min-h-(--target) min-w-(--target) rounded-sm border border-solid border-soft px-2 text-xs text-ink" onClick={() => void actions.stopCompaction(view, echo.id)}>
            중단
          </button>
        )}
      </div>
      {echo.notice !== undefined && <div className="echo-notice text-xs text-warn">{echo.notice}</div>}
      {echo.error !== undefined && <div className="echo-error text-xs text-warn">{echo.error}</div>}
      {!done && <div className="echo-cost text-xs text-mute">{costWords(view)}</div>}
    </div>
  );
}

const count = (value: number): string => value.toLocaleString("ko-KR");

function sizeLine(echo: SessionEcho): string {
  if (echo.sizeError !== undefined) return `대화 크기를 읽지 못했습니다: ${echo.sizeError}`;
  if (echo.tokens === undefined) return "대화 크기를 읽는 중…";
  if (echo.tokens === null) return "대화가 아직 없습니다";
  const share = echo.contextWindow ? ` / ${count(echo.contextWindow)} (${((echo.tokens / echo.contextWindow) * 100).toFixed(1)}%)` : "";
  return `대화 크기: 약 ${count(echo.tokens)} 토큰${share}`;
}

function SessionEchoRow({ echo }: { readonly echo: SessionEcho }) {
  const { usage, messages } = echo;
  const lines = [
    [echo.who, echo.model ?? "기본 모델", `사고 수준 ${thinkingLabel(echo.thinkingLevel)}`].join(" \u00b7 "),
    `메시지: 사람 ${count(messages.user)} \u00b7 답 ${count(messages.assistant)} \u00b7 도구 ${count(messages.tools)}${echo.partial ? " (불러온 범위)" : ""}`,
    `토큰: 입력 ${count(usage.input)} \u00b7 출력 ${count(usage.output)} \u00b7 캐시 읽기 ${count(usage.cacheRead)} \u00b7 캐시 쓰기 ${count(usage.cacheWrite)} \u00b7 비용 $${usage.cost.toFixed(3)}`,
    sizeLine(echo),
  ];
  return (
    <div className={cx(BLOCK, "echo-session")} data-row-key={echo.id}>
      <Typed text={echo.typed} />
      {lines.map((line, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: four fixed lines in a fixed order.
        <div key={index} className={cx("echo-session-line", index === 0 ? "text-ink" : "text-xs text-mute")}>{line}</div>
      ))}
    </div>
  );
}

function EchoRow({ view, echo }: { readonly view: View; readonly echo: Echo }) {
  if (echo.kind === "compact") return <CompactEchoRow view={view} echo={echo} />;
  return echo.kind === "session" ? <SessionEchoRow echo={echo} /> : <HelpEcho echo={echo} />;
}

/** The echoes of `view` placed in its transcript: each after the row it followed, or at the end once that row is gone. */
export function placeEchoes(view: View, echoes: readonly Echo[] | undefined, rowKeys: readonly string[]) {
  const byRow = new Map<string, ReactNode[]>();
  const tail: ReactNode[] = [];
  const keys = new Set(rowKeys);
  for (const echo of echoes ?? []) {
    const row = echo.after !== undefined && keys.has(echo.after) ? echo.after : undefined;
    const drawn = <EchoRow key={echo.id} view={view} echo={echo} />;
    if (row === undefined) tail.push(drawn);
    else byRow.set(row, [...(byRow.get(row) ?? []), drawn]);
  }
  return { after: (rowKey: string): ReactNode => byRow.get(rowKey), tail };
}
