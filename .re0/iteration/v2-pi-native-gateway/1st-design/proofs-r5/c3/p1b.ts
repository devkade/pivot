// F1 proof (crash): SIGKILL between the close commit and the announce. After reopen: the terminal state decided by the close entry is announced exactly once, job completes.
import { boot, hand, hooks, until, sleep, ctx, call, answer, taskOf, leadEnded, readFacts } from "./gw.ts";
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
const DB = "/tmp/arch-1st/r5c3/proofs/p1b.sqlite";
const route = (req: any) => JSON.stringify(req.messages.at(-1)).includes("HANDOFF") ? call([["claim_done", { text: "ok" }]]) : answer("ack");
if (process.argv[2] === "child1") {
  const { h, lead } = await boot(route, { db: DB });
  hooks.afterClose = async () => { console.log("child1: close entry committed; SIGKILL now (before announce)"); process.kill(process.pid, "SIGKILL"); };
  const id = await hand(lead, "k1"); console.log("JOB", id); await sleep(5000); process.exit(1);
} else if (process.argv[2] === "child2") {
  const { h, lead } = await boot(route, { db: DB });
  const jobId: any = Number(process.argv[3]);
  await until(async () => (await taskOf(h, jobId))?.state?.status === "terminal", 6000); await sleep(600);
  const j: any = await taskOf(h, jobId);
  console.log("child2: job outcome =", j.state.outcome?.status, "| Lead told:", (await leadEnded(lead)).join(" | "), "| count =", (await leadEnded(lead)).length);
  await h.close(ctx); process.exit(0);
} else {
  rmSync(DB, { force: true }); rmSync(DB + "-wal", { force: true }); rmSync(DB + "-shm", { force: true });
  const a = spawnSync("node", ["p1b.ts", "child1"], { encoding: "utf8" }); console.log(a.stdout.replace(/JOB \d+\n/, "").trim(), "| exit signal:", a.signal);
  const b = spawnSync("node", ["p1b.ts", "child2", /JOB (\d+)/.exec(a.stdout)![1]], { encoding: "utf8" }); console.log(b.stdout.trim()); if (b.stderr) console.log(b.stderr.slice(0, 600));
}
