import assert from "node:assert/strict";
import { test } from "node:test";
import { canConfirmReport } from "../src/state/actions/selectors.ts";
import { pageShortcut } from "../src/state/shortcuts.ts";
import { initialState } from "../src/state/store.ts";
import type { View } from "../src/state/types.ts";

const report: View = { kind: "report", ticketId: "T1", seq: 7 };

test("E targets only the same newest unhandled result as the confirmation button", () => {
  const state = initialState();
  const route = (candidate: View | undefined) => pageShortcut({ key: "e" }, {
    editable: false, composer: false, hasTab: true, hasReport: canConfirmReport(state, candidate),
  });
  const setReport = (status: string) => {
    state.tickets = [{ ticketId: "T1", status: "completed", updatedAt: 900, latestReport: { state: status, text: "Report", receivedAt: 500, seq: 7 } }];
  };
  for (const status of ["ready", "failed", "dropped"]) {
    setReport(status);
    assert.equal(route(report), "handle-report", status);
  }
  for (const status of ["progress", "blocked", "attention", "unknown"]) {
    setReport(status);
    state.tickets = state.tickets.map((ticket) => ({ ...ticket, questions: [{ id: "q1", reportSeq: 7, text: "Choose", askedAt: 500 }] }));
    assert.equal(route(report), undefined, "a question or non-result cannot be confirmed");
  }
  setReport("ready");
  for (const candidate of [undefined, { kind: "main" }, { kind: "ticket", id: "T1" }, { ...report, seq: 6 }, { ...report, ticketId: "missing" }] as const) {
    assert.equal(route(candidate), undefined);
  }
  state.inbox = { asOf: 900, marks: { T1: { seen: null, aside: [], handled: { seq: 7, receivedAt: 500, state: "ready", text: "Report", at: 900, how: "read" } } } };
  assert.equal(route(report), undefined, "a handled Report has no second action");
  setReport("ready");
  state.tickets = state.tickets.map((ticket) => ({ ...ticket, latestReport: { ...ticket.latestReport!, seq: 8 } }));
  assert.equal(route({ ...report, seq: 8 }), "handle-report", "an older handled mark does not hide a fresh result");
});
