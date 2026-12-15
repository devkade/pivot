// Opt-in model trial. One disposable Pivot core and mock channel per arm. Only model traffic is live.
import { execFileSync } from "node:child_process";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { AssistantMessage, Context } from "@earendil-works/pi-ai";
import { scripted, say, SOURCE, type Scripted, withPivot, workDirEnv } from "@pivot/core/testing";
import { openPiModels } from "@pivot/host";
import { scenes, type Scene } from "./scenes.ts";
import { type Arm, score, trial, verdictOf } from "./trial.ts";

const { values } = parseArgs({ options: {
  yes: { type: "boolean" }, provider: { type: "string" }, model: { type: "string" }, out: { type: "string" },
  scene: { type: "string" }, arm: { type: "string" },
} });
if (!values.yes || !values.model || !values.provider || !values.out) {
  console.log("No model called. To spend tokens: --yes --provider ID --model ID --out NEW_DIR [--scene ui-1] [--arm baseline|review|compact]");
  process.exit(0);
}
const out = resolve(values.out);
await mkdir(out, { mode: 0o700 });
const target = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const runtime = await openPiModels();
const selected = runtime.getModel(values.provider, values.model);
if (!selected) throw new Error("unknown trial model");
const model = selected;

async function measure(scene: Scene, arm: Arm) {
  const start = Date.now();
  const usage = { executor: 0, main: 0, qa: 0 };
  const calls: { role: string; ms: number; tokens: number; cached: number; output: number; prior: string; stop: string }[] = [];
  const ticket = `${scene.id}-${arm}`;
  let ticketId: string | undefined;
  const timeout = AbortSignal.timeout(110_000);
  async function ask(role: keyof typeof usage, context: Context): Promise<AssistantMessage> {
    const began = Date.now();
    const message = await runtime.completeSimple(model, context, { signal: timeout, maxTokens: 1400 });
    const u = message.usage;
    const tokens = u.input + u.output + u.cacheRead + u.cacheWrite;
    usage[role] += tokens;
    const last = context.messages.at(-1);
    const prior = last?.role === "toolResult" && last.isError ? "tool-error" : last?.role ?? "none";
    calls.push({ role, ms: Date.now() - began, tokens, cached: u.cacheRead, output: u.output, prior, stop: message.stopReason });
    if (message.stopReason === "error" || message.stopReason === "aborted") throw new Error(`model stopped: ${message.stopReason}`);
    return message;
  }
  const packet = trial(scene, ticket, target);
  const request = arm === "compact" ? packet.request : packet.packet;
  let brief = arm === "compact" ? packet.compact : packet.baseline;
  let independent = "";
  async function independentCheck() {
    if (arm === "baseline" || (arm === "compact" && scene.observed === undefined)) return;
    const answer = await ask("qa", { messages: [{ role: "user", timestamp: Date.now(), content: `Independently evaluate C1 from the supplied evidence. Return PASS, FAIL or UNKNOWN first, then one supporting quotation.\n${request}` }] });
    independent = answer.content.flatMap(p => p.type === "text" ? [p.text] : []).join("");
    const verdict = verdictOf(independent);
    // In the compact arm the Executor never sees the reviewer's conclusion.
    if (arm === "review") brief = packet.reviewed(verdict === "invalid" ? "unknown" : verdict).brief;
  }
  const { promise: failed, reject: fail } = Promise.withResolvers<never>();
  // A callback can fail before createTicket has returned to the waiter.
  void failed.catch(() => undefined);
  function session(role: "executor" | "main"): Scripted {
    const permitted = role === "executor" ? "report" : "reply";
    let count = 0;
    return { ...scripted(() => say("")), async factory(context) {
      try {
        if (++count > 4) throw new Error(`turn limit: ${role}`);
        const messages = context.messages.map(m => m.role === "system" && m.toolsAdded ? { ...m, toolsAdded: m.toolsAdded.filter(t => t.name === permitted) } : m);
        const reply = await ask(role, { messages });
        if (reply.content.some(p => p.type === "toolCall" && p.name !== permitted)) throw new Error("unexpected tool");
        return reply;
      } catch (error) {
        fail(error);
        return say("");
      }
    } };
  }
  const dir = await mkdtemp(join(out, "instance-"));
  try {
    await independentCheck();
    const sent = await withPivot({ main: session("main"), exec: session("executor"), env: workDirEnv, builtin: { agentHome: join(dir, "home"), workRoot: join(dir, "work"), reportContract: "completion/1" } }, async ({ core, probe, messenger }) => {
      const trigger = await messenger.emit({ text: scene.intent, addressed: false });
      ticketId = (await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, title: "Review the observation", brief })).ticketId;
      timeout.throwIfAborted();
      timeout.addEventListener("abort", () => fail(new Error("trial timeout")), { once: true });
      while (!messenger.sent.length) await Promise.race([failed, new Promise(resolve => setTimeout(resolve, 100))]);
      await Promise.race([failed, probe.mainIdle()]);
      if (messenger.sent.length !== 1) throw new Error("duplicate delivery");
      return messenger.sent[0]!.text;
    });
    const verdict = verdictOf(independent);
    const judgment = arm === "baseline" ? undefined : packet.reviewed(verdict === "invalid" ? "unknown" : verdict).judgment;
    const scored = score(scene, sent, arm);
    return { ticketId, sent, independent, judgment, ...scored, usage, ms: Date.now() - start };
  } finally {
    await rm(dir, { recursive: true, force: true });
    const record = {
      target, ticketId, model: model.id, provider: model.provider, brief, usage, calls, ms: Date.now() - start,
      package: arm === "baseline" ? undefined : request, independent, evidence: packet.evidence,
    };
    await writeFile(join(out, `${ticket}.json`), JSON.stringify(record), { mode: 0o600 });
  }
}

const tasks = (await scenes()).filter(scene => !values.scene || scene.id === values.scene);
if (!tasks.length) throw new Error("unknown scene");
for (const [index, scene] of tasks.entries()) {
  const arms: Arm[] = index % 2 ? ["review", "baseline", "compact"] : ["baseline", "compact", "review"];
  if (values.arm && !arms.some(arm => arm === values.arm)) throw new Error("unknown arm");
  for (const arm of arms) {
    if (values.arm && arm !== values.arm) continue;
    const result = await measure(scene, arm);
    await appendFile(join(out, "results.jsonl"), `${JSON.stringify({ scene: scene.id, arm, expected: scene.expected, ...result })}\n`, { mode: 0o600 });
    console.log(scene.id, arm, result.verdict, result.correct, result.quote);
  }
}
