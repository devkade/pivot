const label = {
  unsent: "아직 안 보냄",
  wait: "Eval 대기",
  deciding: "메인이 결정 중",
  ignored: "무시됨",
  newticket: "새 작업으로 접수됨",
  unavail: "판정 불가 (패널에 표시)",
  ownwait: "Worker 소유 · 전달 대기",
  owndel: "Worker에게 전달됨 · 안 읽음",
  ownread: "Worker가 읽음",
  acked: "Worker가 확인함",
};
export const title = "사람의 요청 메시지 한 건의 여정";
export const state = (v) => label[v.m];
export const group = (v) =>
  ({ unsent: "시작 전", wait: "Eval", deciding: "Eval", ignored: "끝남", newticket: "끝남",
     unavail: "문제", ownwait: "Worker 소유", owndel: "Worker 소유", ownread: "Worker 소유", acked: "끝남" })[v.m];
export const colors = { "시작 전": "tan", Eval: "orange", "Worker 소유": "blue", "끝남": "teal", "문제": "pink" };
export const step = (action, from, to) => ({
  ArrivesOwned: "사람이 보낸다 [이 스레드를 따르는 Ticket이 있다]",
  ArrivesToEval: "사람이 보낸다 [따르는 Ticket이 없다]",
  EvalStarts: "Eval이 시작되고 카드가 메인에게 간다",
  MainIgnores: "메인이 무시한다",
  MainAccepts: "메인이 새 작업으로 접수한다",
  MainAttaches: "메인이 기존 Ticket에 붙인다",
  DeadlineRetries: "마감이 지난다 [1~2번째]",
  DeadlineGivesUp: "마감이 지난다 [3번째]",
  Delivered: "Worker Session에 전달된다",
  Taken: "Worker가 읽는다",
  Acknowledged: "Worker가 확인 응답을 한다",
  HandedBack: "Worker가 범위 밖이라고 되돌린다",
  HandedBackAfterAck: "Worker가 확인한 뒤에 범위 밖이라고 되돌린다",
  RestartRedelivers: "프로세스가 재시작되어 다시 전달한다",
  TicketLetsGo: "Ticket이 읽지 않은 채 끝나 돌려보낸다",
  Done: null,
})[action];
