// F6 proof: a revise placed after a claim makes that claim STALE: it is not verified, the job is not closed, the revise run is not cut, the Lead hears "ended" only for the revised claim.
// Also: revise_job after the close entry is REFUSED to the Lead ("already_ended"), never silently dropped.
import { boot, hand, hooks, until, sleep, ctx, call, answer, taskOf, readFacts, requestDown, events, leadEnded } from "./gw.ts";
let calls = 0;
const route = async (req: any) => {
  const last = req.messages.at(-1); const txt = JSON.stringify(last); calls++;
  if (txt.includes("ENDED")) return answer("ack");
  if (last.role === "toolResult" && txt.includes("worked")) return call([["claim_done", { text: "v2 (after revise)" }]]);
  if (txt.includes("HANDOFF")) return call([["claim_done", { text: "v1" }]]);
  if (txt.includes("GW.REVISE")) return call([["work", { ms: 400 }]]);
  return answer("ok");
};
const { h, lead } = await boot(route);
let jobId: any, lane: any;
jobId = await hand(lead, "k1");
await until(async () => { const t: any = await taskOf(h, jobId); lane = t.state.checkpoint?.lane; return lane && (await readFacts(h, lane)).ents.some((e: any) => e.kind === "gw.claim"); });
console.log("revise_job after claim v1 ->", await requestDown(lane, "revise", "also do X", "c1", lead));
await until(async () => (await taskOf(h, jobId)).state.status === "terminal", 8000); await sleep(200);
const f = await readFacts(h, lane);
console.log("lane gw entries :", f.ents.map((e: any) => e.kind + (e.data?.text ? `(${e.data.text})` : "") + (e.kind === "gw.verify" ? `[claim ${e.data.claim}]` : "")).join(" "));
const close = f.ents.find((e: any) => e.kind === "gw.close"); const claims = f.ents.filter((e: any) => e.kind === "gw.claim");
console.log(`close.claim=${close.data.claim} is the LATEST claim (${claims.at(-1).data.text}): ${close.data.claim === claims.at(-1).id}; revise run completed (work tool result present): ${f.all.some((e: any) => e.kind === "pi.tool-result")}`);
console.log("Lead was told  :", (await leadEnded(lead)).join(" -> "), "(one message, after the revised claim)");
console.log("revise_job after the close entry ->", await requestDown(lane, "revise", "too late", "c2", lead));
await h.close(ctx); process.exit(0);
