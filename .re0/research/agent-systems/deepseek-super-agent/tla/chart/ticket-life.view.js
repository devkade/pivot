const label = {
  none: "아직 Ticket 없음",
  working: "일하는 중",
  idle: "대기 (턴이 끝남)",
  blocked: "막힘 · 사람 필요",
  failed: "실패 · 사람 필요",
  done: "완료",
  dropped: "할 일 없음으로 종료",
  stopped: "사람이 멈춤",
};
export const title = "Ticket 하나의 수명주기";
export const state = (v) => label[v.t];
export const group = (v) =>
  ({ none: "시작 전", working: "진행", idle: "사람 입력 대기", blocked: "사람 입력 대기",
     failed: "사람 입력 대기", done: "끝남", dropped: "끝남", stopped: "멈춤" })[v.t];
export const colors = { "시작 전": "tan", "진행": "blue", "사람 입력 대기": "yellow", "끝남": "teal", "멈춤": "pink" };
export const step = (action, from, to) => ({
  Accept: "첫 요청이 접수된다",
  TurnEnds: "Worker가 보고 없이 턴을 마친다",
  ReportsReady: "Worker가 완료를 보고한다",
  ReportsDropped: "Worker가 할 일이 없다고 보고한다",
  ReportsBlocked: "Worker가 막혔다고 보고한다",
  ReportsFailed: "Worker가 실패를 보고한다",
  FollowUpWakes: "사람의 후속 메시지가 Worker에게 간다",
  FollowUpReopens: "사람의 메시지가 와서 다시 열린다",
  PersonStops: "사람이 멈추라고 한다",
  Done: null,
})[action];
