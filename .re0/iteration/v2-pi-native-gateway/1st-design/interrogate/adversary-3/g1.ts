// Probe G: /cancel = snapshot pi.inbox; root.abort(); re-submit withdrawn wakes. (1) a job wake that arrives AFTER the snapshot but before/while abort runs. (2) replay of the original requestId after withdrawal.
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { ctx, answer, makeModels, sleep } from "./proto.ts";
const { models, model } = makeModels(async (req: any) => { const t = JSON.stringify(req.messages.at(-1)); if (t.includes("SLOW")) await sleep(1500); return answer("ok"); }, 50);
const h = await Harness.open(new MemoryStorage(), { models, registry: createRegistry() }, ctx);
const lead = await h.root(ctx, { agent: { model } }); h.resume();
const slow = await lead.submit({ type: "input", content: "SLOW user chat", whenBusy: "steer" }, ctx);
await sleep(200);
const inbox = async () => ((await lead.viewState(ctx)) as any).value.docs["pi.inbox"];
const wake = (id: string, txt: string) => lead.submit({ type: "input", content: txt, whenBusy: "followUp", requestId: id, entry: { kind: "gw.report", data: { id } } } as any, ctx);
let s3: any; const w1 = await wake("ask:e1", "WAKE ask 1");
const snapshot = JSON.stringify(await inbox());              // /cancel step 1: snapshot inbox
const w2 = await wake("ask:e2", "WAKE ask 2 (arrives after snapshot)");   // job tick lands in the window
const ab = lead.abort(ctx);                                   // /cancel step 2
await sleep(30); const w3 = await wake("ask:e3", "WAKE ask 3 (arrives while abort is draining)"); s3 = w3;
await ab;
const s: any[] = []; for (const w of [w1, w2]) s.push((await w.wait(ctx)) as any);
console.log("snapshot contained:", (JSON.parse(snapshot)?.items ?? JSON.parse(snapshot)?.queue ?? snapshot).length ?? snapshot.slice(0, 200));
const r3 = await Promise.race([s3.wait(ctx).then((x: any) => x.status + "/" + (x.reason ?? "")), sleep(2000).then(() => "NEVER SETTLES (2s)")]);
console.log("w3 (submitted while abort drains):", r3, "| inbox:", JSON.stringify(await inbox()).slice(0, 300), "| Lead run live:", !!((await lead.viewState(ctx)) as any).value.docs["pi.live"]?.run);
console.log("w1 (in snapshot):", s[0].status, s[0].reason ?? "", "| w2 (after snapshot):", s[1].status, s[1].reason ?? "");
// replay of the original requestId (job replays tick after restart / next tick re-derives)
try { const r = await wake("ask:e1", "WAKE ask 1 again"); const rs: any = await r.wait(ctx); console.log("resubmit SAME requestId:", rs.status, rs.reason ?? ""); } catch (e: any) { console.log("resubmit SAME requestId THROWS:", e.constructor.name, e.message); }
const r2 = await wake("ask:e1:after:c1", "WAKE ask 1 (new id)"); console.log("resubmit NEW requestId:", ((await r2.wait(ctx)) as any).status);
const ents = (await lead.entries({}, 50, undefined, ctx)).items.filter((e: any) => e.kind === "gw.report").map((e: any) => e.data.id);
console.log("gw.report placed in Lead:", ents.join(","), "=> ask:e2 never reached the Lead; nothing re-submits it");
await h.close(ctx);
