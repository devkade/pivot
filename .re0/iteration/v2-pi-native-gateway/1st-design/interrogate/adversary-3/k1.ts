// Probe K: kill -9 right after cancel_job's abortTask commit ("marked"), while the lane is mid tool call. After restart: does the lane redo model/tool work before the abort handler runs ("never resurrect")? Reports?
import { boot, hand, until, sleep, ctx, call, answer, readFacts } from "./proto.ts";
import { appendFileSync, readFileSync, existsSync, rmSync } from "node:fs";
const mode = process.argv[2]; const LOG = process.env.DB + ".log";
const route = async (req: any) => {
  const last = JSON.stringify(req.messages.at(-1));
  appendFileSync(LOG, `model-call:${mode}:${last.includes("HANDOFF") ? "handoff" : req.messages.at(-1).role}\n`);
  if (last.includes("HANDOFF")) return call([["work", { ms: 2500 }]]);
  if (req.messages.at(-1).role === "toolResult") return call([["claim_done", { text: "claimed" }]]);
  return answer("ok");
};
if (mode === "start") {
  for (const s of ["", "-wal", "-shm", ".log"]) rmSync(process.env.DB + s, { force: true });
  const { h, lead } = await boot(route);
  const id = await hand(lead, "k1"); await sleep(700);
  console.log("marked:", await h.abortTask(id, ctx));
  process.kill(process.pid, "SIGKILL");
} else {
  const { h, lead } = await boot(route);
  const tasks: any[] = ((await h.inspect(ctx)) as any).tasks;
  const job = tasks.find((t) => t.record.kind === "gw.job");
  await until(async () => ((await h.getTask(job.record.id, ctx)) as any)?.state?.status === "terminal", 8000);
  await sleep(3500);
  const t: any = await h.getTask(job.record.id, ctx);
  const laneId = await lead.commit(async (tx: any) => (await tx.scanConversations({ ownerTaskId: job.record.id }, 1)).items[0].id, ctx);
  const f = await readFacts(h, laneId);
  console.log("job:", JSON.stringify(t.state.outcome), "| lane transcript:", f.all.map((e: any) => e.kind).join(","));
  console.log(readFileSync(LOG, "utf8").trim().split("\n").join(" ; "));
  process.exit(0);
}
