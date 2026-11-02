// F7: verify fails -> Lead revises -> lane replies with prose and stops (no claim, no ask). Old view: "running". Fix: "no FRESH claim" rule.
import { boot, hand, opts, until, sleep, ctx, call, answer, lastText, readFacts, viewJob } from "./gw.ts";
const { h, lead } = await boot((req: any) => { const t = lastText(req).text;
  if (t.includes("HANDOFF")) return call([["claim_done", { text: "v1" }]]);
  if (t.includes("REVISE")) return answer("Sure, I will look into it later.");
  return answer("ok"); });
opts.verifyOk = () => false;
const id = await hand(lead, "k1");
let lane: any;
await until(async () => { const t: any = await h.getTask(id, ctx); lane = t.state.checkpoint?.lane; return !!lane && (await readFacts(h, lane)).ents.some((e) => e.kind === "gw.verify"); }, 6000);
const v = async () => { const f = await readFacts(h, lane); return `busy=${f.busy} -> ${viewJob({ busy: f.busy, ents: f.ents })}`; };
console.log("after failed verify:         ", await v());
const conv = (await h.conversation(lane, ctx))!;
await (await conv.submit({ type: "input", content: "REVISE: fix it", whenBusy: "steer", requestId: "rev:1", entry: { kind: "gw.revise", data: {} } } as any, ctx)).wait(ctx);
const seen = new Set<string>(); for (let i = 0; i < 100; i++) { seen.add(await v()); await sleep(10); }
console.log("lane idle, revised, no claim:", [...seen].join(" | "), "(100 samples over ~1s)");
process.exit(0);
