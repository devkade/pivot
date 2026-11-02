// Experiment 2b: abortTask + late submit, then SIGKILL before the cascade finishes; reopen and observe.
import { ctx } from "./common.ts";
import { Job, openHarness, until, laneOf, laneRuns } from "./job.ts";
const path = process.argv[3]; const mode = process.argv[2];
if (mode === "child") {
  const { h, root } = await openHarness(path); h.resume();
  const jobId = await root.commit(async (tx) => tx.createTask(Job, { brief: "read 3 papers" }, { ownership: { kind: "conversation" }, background: true }), ctx);
  await until(async () => ((await h.getTask(jobId, ctx)) as any)?.state?.status === "sleeping");
  const lane = (await laneOf(h, jobId))!; const laneConv = (await h.conversation(lane, ctx))!; await laneConv.waitForIdle(ctx);
  console.log("child: job", jobId, "lane", lane);
  const p1 = h.abortTask(jobId, ctx); // do not await: kill as early as possible
  const p2 = laneConv.submit({ type: "input", content: "REVISE racing cancel", requestId: "rev:race" }, ctx);
  await Promise.race([p2, new Promise((r) => setTimeout(r, 30))]);
  console.log("child: killing; abort settled?", await Promise.race([p1.then((x) => x), Promise.resolve("pending")]));
  process.kill(process.pid, "SIGKILL");
} else {
  const { h, root } = await openHarness(path);
  const insp: any = await h.inspect(ctx);
  console.log("parent before resume: live tasks", insp.tasks?.map((t: any) => `${t.name}:${t.status}${t.abortRequested ? "(marked)" : ""}`).join(", "));
  h.resume();
  await new Promise((r) => setTimeout(r, 2500));
  const tasks = (await (h as any).inspect(ctx)).tasks ?? [];
  console.log("parent after resume: live tasks", tasks.map((t: any) => `${t.name}:${t.status}`).join(", ") || "(none)");
  console.log("parent: lane model calls after reopen:", JSON.stringify(laneRuns));
  const job: any = await h.getTask(7 as any, ctx); console.log("parent: job", job?.state?.status, JSON.stringify(job?.state?.outcome ?? {}), "marked", job?.abortRequested ?? job?.state?.abortRequested);
  const sub: any = await h.submission(Object.assign("", {}) as any, ctx).catch(() => undefined); void sub;
  await h.close(ctx);
}
