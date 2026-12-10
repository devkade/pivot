// Where a composer's message goes, and every word that says so (#147): the chip, the label, the hint and the
// placeholder are read from one answer, so they cannot name two places. Plain values; no DOM.

import { resumesOnSend } from "../outcome.ts";
import type { View } from "../types.ts";

const MAIN_WORDS = { chip: "받는 곳: Main", hint: "Main에게", placeholder: "Main에게 보낼 말, 예: 왜 멈췄어?" };
const EXECUTOR_WORDS = { chip: "받는 곳: Executor", hint: "이 Ticket의 Executor에게", placeholder: "Executor에게 보낼 말, 예: 실패한 테스트를 다시 돌려 줘" };

export interface Destination {
  readonly to: "main" | "ticket";
  readonly switchable: boolean;
  readonly label: string;
  readonly chip: string;
  readonly hint: string;
  readonly placeholder: string;
  readonly note?: string;
}

/**
 * Where the composer of `view` sends: `to` is "main" or "ticket" (the Ticket's Executor). `chosen` is the person's pick
 * in a Ticket's view ("ticket" or "main"), `status` the Ticket's status, `undefined` while it is unknown. A Stopped
 * Ticket never resumes (GLOSSARY: Stopped) and its Executor refuses a delivery, so its composer sends to Main whatever
 * was picked, cannot switch, and `note` says why. `switchable` is whether the chip offers the other destination. A
 * Report's document asks Main for follow-up work about that Report, and sending is the reply that handles it.
 */
export function destination(view: View, status: string | undefined, chosen: string | undefined): Destination {
  if (view.kind === "report") {
    return { to: "main", switchable: false, label: "Main에게 후속 요청", ...MAIN_WORDS, placeholder: "후속 작업이 있을 때만, 예: 운영 반영 전에 실패 로그 예시도 추가해 줘" };
  }
  if (view.kind !== "ticket") {
    return { to: "main", switchable: false, label: "Main에게", ...MAIN_WORDS, placeholder: "Main에게 보낼 말, 예: 지금 뭐가 실행 중이야?" };
  }
  if (status === "stopped") {
    return { to: "main", switchable: false, label: "Main에게 (이 Ticket에 대해)", ...MAIN_WORDS, note: "중지된 Ticket은 다시 열리지 않습니다. 메시지는 Main으로 갑니다." };
  }
  if (chosen === "main") return { to: "main", switchable: true, label: "Main에게 (이 Ticket에 대해)", ...MAIN_WORDS };
  // An ended Ticket's composer stays live (decision D4): the label says that sending reopens it.
  const label = resumesOnSend(status) ? "이 Ticket의 Executor에게 (보내면 Ticket이 다시 열립니다)" : "이 Ticket의 Executor에게";
  return { to: "ticket", switchable: true, label, ...EXECUTOR_WORDS };
}
