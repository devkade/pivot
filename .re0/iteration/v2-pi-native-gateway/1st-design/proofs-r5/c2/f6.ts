// F6: revise placed AFTER a claim. Old: stale claim verified, job completed, revise run cut, nobody told. Fix: claims go stale on any later Down entry.
// Case A: revise lands while the lane is idle after its claim but BEFORE the job verifies (gate: poll slowed so the revise wins).
// Case B: revise lands DURING verify (hooks.duringVerify): the decision commit's guard discards the stale verdict.
import { boot, hand, hooks, opts, until, sleep, ctx, call, answer, lastText, ev, note, readFacts, viewJob, leadLog } from "./gw.ts";
async function run(label: string, mode: "A" | "B") {
  ev.length = 0; for (const k of Object.keys(hooks)) delete (hooks as any)[k];
  let claims = 0;
  const { h, lead } = await boot((req: any) => { const t = lastText(req).text;
    if (t.includes("HANDOFF")) { claims++; return call([["claim_done", { text: "v1 (old work)" }]]); }
    if (t.includes("REVISE")) return call([["work", { ms: 500, tag: "revised work" }]]);
    if (req.messages.at(-1).role === "toolResult" && JSON.stringify(req.messages.at(-1)).includes("worked")) return call([["claim_done", { text: "v2 (revised work)" }]]);
    if (t.includes("JOB_DONE")) return answer("Done! (v2)"); return answer("ok"); });
  let lane: any; let id: any;
  const revise = async () => { const conv = (await h.conversation(lane, ctx))!;
    await conv.submit({ type: "input", content: "REVISE: also do X", whenBusy: "steer", requestId: "rev:1", entry: { kind: "gw.revise", data: {} } } as any, ctx); note("revise submitted"); };
  if (mode === "A") opts.poll = 400; else opts.poll = 40;
  if (mode === "B") hooks.duringVerify = async () => { const t: any = await h.getTask(id, ctx); lane = t.state.checkpoint.lane; await revise(); await sleep(150); };
  id = await hand(lead, "k1");
  if (mode === "A") { await until(async () => { const t: any = await h.getTask(id, ctx); lane = t.state.checkpoint?.lane; return !!lane && (await readFacts(h, lane)).ents.some((e) => e.kind === "gw.claim"); }, 5000); await revise(); }
  await until(async () => ((await h.getTask(id, ctx)) as any).state.status === "terminal", 9000);
  await sleep(300);
  const f = await readFacts(h, lane);
  const claimsSeen = f.ents.filter((e) => e.kind === "gw.claim").map((e) => e.data.text);
  const ver = f.ents.filter((e) => e.kind === "gw.verify").map((e) => `verify(pass=${e.data.pass}, claim#${f.ents.findIndex((x) => x.id === e.data.claim)})`);
  console.log(`[${label}] lane gw entries: ${f.ents.map((e) => e.kind.replace("gw.", "")).join(",")} | claims: ${JSON.stringify(claimsSeen)} | ${ver.join(" ")}`);
  console.log(`   job=${JSON.stringify(((await h.getTask(id, ctx)) as any).state.outcome)} revised work ran: ${ev.some((s) => s.includes("revised work"))} | Lead saw: ${(await leadLog(lead)).join(" -> ")}`);
  console.log("   timeline: " + ev.filter((x) => x.includes("GUARD") || x.includes("revise")).map((x) => x.replace(/^\+ *\d+ms /, "")).join(" ; "));
  console.log(`   verified claim is the NEW one: ${ver.length === 1 && f.ents.findIndex((x) => x.id === f.ents.filter((e) => e.kind === "gw.verify")[0].data.claim) === f.ents.map((e) => e.data?.text).indexOf("v2 (revised work)")}`);
  await h.close(ctx);
}
await run("A revise after claim, before verify", "A");
await run("B revise DURING verify (guard in decision commit)", "B");
process.exit(0);
