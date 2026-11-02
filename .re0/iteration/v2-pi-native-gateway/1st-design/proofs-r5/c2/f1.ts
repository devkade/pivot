// F1: cancel_job racing the end of a job. Intent: the user NEVER hears "done" and then sees the job end cancelled (or vice versa).
// Adapted from repros/a1/t2.ts, a3/c1-c3.ts. Three injection points around the DECISION COMMIT.
import { boot, hand, hooks, until, sleep, ctx, call, answer, lastText, cancelJob, routeAnswers, leadLog, taskOutcome, ev, note } from "./gw.ts";
async function run(label: string, setHook: (h: any, getId: () => any) => void) {
  ev.length = 0; for (const k of Object.keys(hooks)) delete (hooks as any)[k];
  const { h, lead } = await boot((req: any) => { const t = lastText(req).text;
    if (t.includes("HANDOFF")) return call([["claim_done", { text: "ok" }]]);
    if (t.includes("JOB_DONE")) return answer("Done! Here is the result."); return answer("ok"); });
  let id: any; let cancelResult: any;
  setHook(h, () => id);
  const doCancel = async () => { cancelResult = await cancelJob(h, id); };
  (hooks as any).cancel = doCancel;
  id = await hand(lead, "k1");
  await until(async () => ((await h.getTask(id, ctx)) as any).state.status === "terminal", 6000);
  await sleep(300);
  const log = await leadLog(lead);
  console.log(`[${label}] job outcome=${await taskOutcome(h, id)} cancel_job returned=${cancelResult ?? "-"} Lead saw: ${log.join(" -> ") || "(nothing)"}`);
  if (label.startsWith("no cancel")) console.log("   egress routes the Lead answer to the origin thread:", JSON.stringify(await routeAnswers(lead, h)));
  await h.close(ctx);
}
let cancelAt = (name: "duringVerify" | "afterDecision" | "afterWake") => (h: any, id: any) => { (hooks as any)[name] = async () => { void (hooks as any).cancel(); await sleep(120); }; };
await run("cancel arrives during verify, BEFORE decision commit ", cancelAt("duringVerify"));
await run("cancel arrives AFTER decision commit, before wake      ", cancelAt("afterDecision"));
await run("cancel arrives after wake, before terminal commit     ", cancelAt("afterWake"));
await run("no cancel (control)                                   ", () => {});
process.exit(0);
