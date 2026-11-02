// Experiment 2: after abortTask(job), is a late submit into the job-owned lane conversation admitted, and does it run?
import { ctx } from "./common.ts";
import { Job, openHarness, until, laneOf, laneRuns } from "./job.ts";

const { h, root } = await openHarness();
h.resume();
const jobId = await root.commit(async (tx) => tx.createTask(Job, { brief: "read 3 papers" }, { ownership: { kind: "conversation" }, background: true }), ctx);
await until(async () => ((await h.getTask(jobId, ctx)) as any)?.state?.status === "sleeping");
const lane = (await laneOf(h, jobId))!;
const laneConv = (await h.conversation(lane, ctx))!;
await laneConv.waitForIdle(ctx);
console.log("before abort, lane runs:", JSON.stringify(laneRuns));
const before = laneRuns.length;

const marked = await h.abortTask(jobId, ctx);
console.log("abortTask ->", marked);
let late: any, err: any;
try { late = await laneConv.submit({ type: "input", content: "REVISE after cancel", requestId: "rev:1" }, ctx); } catch (e: any) { err = e?.message ?? String(e); }
console.log("late submit:", err ? `threw: ${err}` : `admitted id=${late.id}`);
await until(async () => ((await h.getTask(jobId, ctx)) as any)?.state?.status === "terminal", 3000);
const job: any = await h.getTask(jobId, ctx);
if (late) { const s: any = await Promise.race([late.wait(ctx), new Promise((r) => setTimeout(() => r({ status: "pending(no settle in 3s)" }), 3000))]); console.log("late submission settled:", s.status, s.reason ?? ""); }
await new Promise((r) => setTimeout(r, 500));
console.log("job status:", job.state.status, JSON.stringify(job.state.outcome ?? {}));
console.log("lane runs after abort:", JSON.stringify(laneRuns.slice(before)));
// try a submit after the job is terminal too
let err2: any, late2: any;
try { late2 = await laneConv.submit({ type: "input", content: "REVISE after terminal", requestId: "rev:2" }, ctx); } catch (e: any) { err2 = e?.message ?? String(e); }
if (late2) { const s: any = await Promise.race([late2.wait(ctx), new Promise((r) => setTimeout(() => r({ status: "pending(3s)" }), 3000))]); console.log("submit after terminal:", s.status, s.reason ?? ""); } else console.log("submit after terminal threw:", err2);
console.log("lane runs total after:", JSON.stringify(laneRuns.slice(before)));
await h.close(ctx);
