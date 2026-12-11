// Which SIGKILL tests `pnpm run check` runs (once on dev after a batch of merges). Most kill points crash at a
// failpoint that packages/core/test already crashes in-process over the same story (its kit rejects every commit after the point, which is a crash as storage sees it), so
// running them through a real process again on every merge batch buys little. The merge set keeps what only a real
// process shows (the real messenger's in-doubt send, an external Executor killed inside its own call, a kill inside a
// model call or a codemode script, a message posted while the host is down) and one or two points per area so the real
// assembly is still exercised. Catch-up after downtime runs twice here (CP-D1 after a kill at a commit, KS7 after a kill
// inside a model call); its other copies are release only.
//
//   PIVOT_KILL_SET=merge   only the merge set; every other kill test is skipped as release only
//   PIVOT_KILL_SET=all     every kill test (the default, and what a release candidate and `release.yml` run)

type KillSet = "merge" | "all";

export const MERGE_SET: ReadonlyMap<string, string> = new Map([
  ["K-R2", "the whole assembly through one kill after the receive commit"],
  ["K-R3b", "a kill inside Main's relay model call"],
  ["K-E1", "real bash in the Ticket's work directory across a kill inside a model call"],
  ["K-O3c", "an in-doubt send found in the thread history by the real messenger"],
  ["CP-D1", "messages posted while the host is down are caught up"],
  ["KF3", "the Resume boundary on real SQLite"],
  ["KS1", "a stop cut off before its commit is redone end to end: the Trigger reaches Main again and Main confirms once"],
  ["KR3", "the retry's start phase reruns from its top"],
  ["KS7", "a stop posted while the host is down"],
  ["KA1", "the earliest attention crash, replayed through the whole story"],
  ["K4", "the restart limit reaches compaction through the host"],
  // The limit's own ending: the Ticket turns `faulted` and the fault note names it to Main by the alias a person reads.
  // Twenty seconds, and it is the only kill test that reaches the fault note (`noticeFaulted`); K4 reaches the limit
  // through compaction without one.
  ["RL-at", "the restart limit ends the Ticket faulted and Main is told once"],
  ["KC2", "models in flight in a two-Ticket process"],
  ["CM1", "a kill inside a codemode script"],
  ["X2", "a kill inside an external Executor's start, after its effect landed"],
  ["X3", "a kill inside an external Executor's deliver"],
  ["X6", "a kill inside an external Executor's stop"],
  ["W6", "a kill during the Watchdog's Recovery pass"],
]);

export function killSetOf(value: string | undefined): KillSet {
  if (value === undefined || value === "" || value === "all") return "all";
  if (value === "merge") return "merge";
  throw new Error(`PIVOT_KILL_SET must be "merge" or "all", not ${JSON.stringify(value)}`);
}

const KILL_SET: KillSet = killSetOf(process.env.PIVOT_KILL_SET);

// The `skip` option for a kill test's describe: false runs it, a string skips it with that reason.
export function releaseOnly(id: string, set: KillSet = KILL_SET): false | string {
  return set === "all" || MERGE_SET.has(id) ? false : "release only (PIVOT_KILL_SET=merge)";
}
