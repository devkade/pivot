// What the page says about its link to Pivot, the Health board and the Ticket list (#148), as plain values: a word for
// the state, the time it rests on, and the raw error kept for a detail line, never the label. No DOM.

import { clock } from "./time.ts";
import type { HealthRow } from "./types.ts";

// Failed attempts in a row before "reconnecting" becomes "cannot reach Pivot" with a Retry: a follow retries every
// 2 s, so a restart that takes a few seconds never shows it.
export const UNREACHABLE_AFTER = 3;

const heardAt = (at: number | undefined, now: number): string => (at ? ` \u00b7 마지막 수신 ${clock(at, now)}` : "");

export interface ConnectionInput {
  readonly connected: boolean;
  readonly failures: number;
  readonly lastEventAt: number | undefined;
  readonly detail: string | undefined;
}

export interface ConnectionWords {
  readonly state: "live" | "reconnecting" | "unreachable";
  readonly label: string;
  readonly detail: string | undefined;
  readonly retry: boolean;
}

/**
 * The connection in one of three states: `live`; `reconnecting` while fewer than `UNREACHABLE_AFTER` attempts failed
 * in a row; `unreachable` after that, which offers a Retry. Both down states name when Pivot was last heard from.
 * `detail` is the last error's text, for a detail line.
 */
export function connectionWords({ connected, failures, lastEventAt, detail }: ConnectionInput, now: number): ConnectionWords {
  if (connected) return { state: "live", label: "연결됨", detail: undefined, retry: false };
  if (failures < UNREACHABLE_AFTER) return { state: "reconnecting", label: `다시 연결하는 중${heardAt(lastEventAt, now)}`, detail, retry: false };
  return { state: "unreachable", label: `Pivot에 연결할 수 없습니다${heardAt(lastEventAt, now)}`, detail, retry: true };
}

export interface HealthInput {
  readonly entries: readonly HealthRow[] | undefined;
  readonly failed: boolean;
  readonly readAt: number | undefined;
}

/**
 * The Health board as one line and the entries under it, those that are not ok first. `entries` is the last read
 * that worked (`undefined` before one has); `failed` says the latest read failed, and then the line keeps the last
 * state and says when it was read (`readAt`).
 */
export function healthSummary({ entries, failed, readAt }: HealthInput, now: number): { label: string; attention: boolean; entries: HealthRow[] } {
  if (entries === undefined) return { label: failed ? "Health board를 불러오지 못했습니다" : "", attention: false, entries: [] };
  const bad = entries.filter((entry) => entry.status !== "ok");
  const count = entries.length.toLocaleString("ko-KR");
  const state = entries.length === 0 ? "점검 항목 없음" : bad.length === 0 ? `점검 ${count}개 모두 정상` : `점검 ${count}개 중 ${bad.length.toLocaleString("ko-KR")}개 주의 필요`;
  return {
    label: failed ? `${state} \u00b7 ${clock(readAt, now)}에 읽은 상태` : state,
    attention: bad.length > 0,
    entries: [...bad, ...entries.filter((entry) => entry.status === "ok")],
  };
}

/** The line over the Ticket list when its latest read failed: the list shown is the one read at `readAt`. */
export function listWords({ failed, readAt }: { failed: boolean; readAt: number | undefined }, now: number): string | undefined {
  if (!failed) return undefined;
  return readAt ? `목록을 새로 읽지 못했습니다 \u00b7 ${clock(readAt, now)}에 읽은 목록` : "목록을 읽지 못했습니다";
}

// A said answer is its first line, cut: enough to tell which answer came, not the answer read aloud whole.
const SPOKEN_MAX = 140;

const firstLine = (text: string): string => {
  const line = text.split("\n").find((each) => each.trim() !== "")?.trim() ?? "";
  const chars = [...line];
  return chars.length > SPOKEN_MAX ? `${chars.slice(0, SPOKEN_MAX - 1).join("")}\u2026` : line;
};

/**
 * What the status line says for the finished answers one stream event brought: whose they are, then each answer's
 * first non-empty line, cut at whole characters. One line for the whole batch, so no answer overwrites another before
 * a screen reader reads it. Undefined when no answer has text.
 */
export function answerWords(name: string, texts: readonly string[]): string | undefined {
  const lines = texts.filter((text) => text.trim() !== "").map(firstLine);
  if (lines.length === 0) return undefined;
  return lines.length === 1 ? `${name} 답변: ${lines[0]}` : `${name} 답변 ${lines.length}개: ${lines.join(" \u00b7 ")}`;
}
