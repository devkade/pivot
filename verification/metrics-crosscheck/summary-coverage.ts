import { renderSummary, SUMMARY_OPEN_MAX } from "../../packages/core/src/compaction.ts";
const digest = Array.from({ length: 20 }, (_, i) => `· trigger ${i} Kade @discord:${i}: ` + "d".repeat(100));
function build(n: number, every: number, qLen: number, qPer: number) {
  return Array.from({ length: n }, (_, i) => ({
    ticketId: `t${String(i).padStart(5, "0")}x`, title: `Ticket ${i} ` + "x".repeat(70), status: "working", stage: "open", startThread: `discord:${1000 + i}`, threads: [`discord:${1000 + i}`],
    startedAt: 1, updatedAt: 1_700_000_000_000 + i, assignments: 1, latest: "progress: " + "l".repeat(150),
    questions: every > 0 && i % every === 0 ? Array.from({ length: qPer }, (_, k) => ({ id: `q${i}_${k}`, text: "q".repeat(qLen), blocking: false, seq: k, askedAt: 1 })) : [],
  })) as any;
}
function at(n: number, every: number, qLen: number, qPer: number) {
  const open = build(n, every, qLen, qPer);
  const text = renderSummary({ asOf: 1_700_000_000_000, open: open.slice(0, SUMMARY_OPEN_MAX), openTotal: n, ended: [], endedTotal: 0, digest });
  const kept = (text.match(/^ticket t\d{5}x/gm) ?? []).length;
  const expected = Math.min(n, SUMMARY_OPEN_MAX);
  const overflowExpected = n > SUMMARY_OPEN_MAX;
  const overflowShown = /open-overflow:/.test(text);
  const endsCut = text.endsWith("...");
  return { kept, expected, overflowExpected, overflowShown, endsCut, len: text.length };
}
for (const [label, every, qLen, qPer] of [["no questions", 0, 0, 0], ["1 in 3 tickets has 1 question (200 chars)", 3, 200, 1], ["every ticket has 1 question (200 chars)", 1, 200, 1], ["every ticket has 3 questions (200 chars)", 1, 200, 3]] as const) {
  let firstLoss = "none up to 40", firstOverflowLoss = "-";
  for (let n = 1; n <= 100; n++) {
    const r = at(n, every, qLen, qPer);
    if (firstLoss === "none up to 40" && r.kept < r.expected) firstLoss = `n=${n}: ${r.kept}/${r.expected} ticket lines`;
    if (firstOverflowLoss === "-" && r.overflowExpected && !r.overflowShown) firstOverflowLoss = `n=${n}`;
  }
  const r41 = at(41, every, qLen, qPer), r60 = at(60, every, qLen, qPer);
  console.log(`${label}\n   first lost ticket line: ${firstLoss}\n   open-overflow notice first missing (when expected): ${firstOverflowLoss}\n   n=41: kept ${r41.kept}/${r41.expected}, overflow shown ${r41.overflowShown}, tail cut ${r41.endsCut}, len ${r41.len}\n   n=60: kept ${r60.kept}/${r60.expected}, overflow shown ${r60.overflowShown}, tail cut ${r60.endsCut}, len ${r60.len}`);
}
