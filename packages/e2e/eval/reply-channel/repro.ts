#!/usr/bin/env node
// Reproduces the "Main answers in plain text and never calls reply" failure seen on pivot-dev on 2026-11-10.
// It replays Main's real conversation from a COPY of a pivot.sqlite (never the live file), appends one new
// person trigger, and asks the configured Main model N times. Each run is classified by what Main did before
// its turn ended: called reply (ok), ended with text only (bug), or called nothing (silent). Read tools get a
// canned result so a run can continue to its answer. Never part of npm test.
//
//   PIVOT_CONFIG_PATH=~/.pivot-dev/bot/config.json node packages/e2e/eval/reply-channel/repro.ts \
//     --db /tmp/repro/pivot.sqlite [--conversation 1] [--n 5] [--history all|none|<last-k-messages>] [--text "..."]
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import { answerLine } from "../../../core/src/messages.ts";
import { createCoreExtensions } from "../../../core/src/tools.ts";

const { values } = parseArgs({
  options: {
    db: { type: "string" },
    conversation: { type: "string", default: "1" },
    n: { type: "string", default: "5" },
    history: { type: "string", default: "all" },
    text: { type: "string", default: "지금 Main 모델 이름만 알려줘." },
    thread: { type: "string", default: "discord:1502217737911668778" },
    // Drop the lines main.md gained in this branch, to A/B the wording on the same history.
    "old-wording": { type: "boolean", default: false },
    // After a text-only end, send this one corrective message and see whether Main then calls reply.
    nudge: { type: "boolean", default: false },
    // Prompt variants to A/B, comma-separated: card (rule on the trigger card), top (rule as the role's first line),
    // tool (rule in the reply tool's description).
    variant: { type: "string", default: "" },
    // Deterministic lever: tool_choice "required" plus a terminal done tool, so a turn cannot end in plain text.
    "tool-choice": { type: "boolean", default: false },
    // The shipped answer rule: the card's answer line is the core's own text (messages.ts) and a run that ends in
    // text is answered by the core (main-answer.ts), so `textOnly` counts as delivered. Before 2026-11-11 this arm
    // was the reply guard's: a nudge, then Pivot sending the text.
    shipped: { type: "boolean", default: false },
  },
});
if (!values.db) throw new Error("--db <copy of pivot.sqlite> is required");

const db = new DatabaseSync(values.db, { readOnly: true });
const rows = db.prepare("select id, record from entries where conversation_id = ? order by id").all(Number(values.conversation)) as { id: number; record: string }[];
let systemPrompt = "";
const history: any[] = [];
for (const row of rows) {
  const record = JSON.parse(row.record);
  for (const message of record.model ?? []) {
    if (message.role === "system") systemPrompt = Object.values(message.sections ?? {}).join("\n\n");
    else history.push(message);
  }
}
// Never start a cut history on a tool result whose call was cut away.
function lastMessages(k: number): any[] {
  let start = Math.max(0, history.length - k);
  while (start < history.length && history[start].role !== "user") start++;
  return history.slice(start);
}
if (values["old-wording"]) {
  const before = systemPrompt.length;
  systemPrompt = systemPrompt.split("\n").filter((l) => !/^- (Text you write in this conversation reaches no one|Write each create_ticket brief so|Answer in the language the person wrote in)/.test(l)).join("\n");
  if (systemPrompt.length === before) throw new Error("--old-wording: the new lines are not in this system prompt");
}
const kept = values.history === "all" ? history : values.history === "none" ? [] : lastMessages(Number(values.history));

const variants = new Set(values.variant!.split(",").filter(Boolean));
const CHANNEL_RULE = "You talk to people only through the reply tool: text you write in this conversation is delivered to no one.";
if (variants.has("top")) systemPrompt = systemPrompt.replace("You are the Main Session of Pivot.", `You are the Main Session of Pivot. ${CHANNEL_RULE}`);
const ext = createCoreExtensions(() => { throw new Error("not called"); }, {} as never) as any;
const tools = ext.main.tools.map((t: any) => ({ name: t.name, description: t.name === "reply" && variants.has("tool") ? `The only way a person sees anything from you: text outside this tool is never delivered. ${t.description}` : t.description, parameters: t.parameters }));
if (values["tool-choice"]) tools.push({ name: "done", description: "End your turn. Call it when you have nothing more to send, or when the message needs no answer.", parameters: { type: "object", properties: {}, additionalProperties: false } });
const requestOptionsOf = (host: any) => ({ ...(host.thinkingLevel === "off" ? {} : { reasoning: host.thinkingLevel }), ...(values["tool-choice"] ? { toolChoice: "required" } : {}) }) as any;
const READ_RESULT: Record<string, string> = {
  find_tickets: "tickets: showing 2 of 2 matching\ncounts: working 2, completed 7\nticket 0dee9be4bbf91668 (working) \"Show times in KST\"\nticket f672de30a9f95887 (working) \"Operations watchdog ideation\"",
  read_health: "messenger discord/pivot-dev: ok\ncore/main-compaction: ok",
};

const { buildModels, loadPivotConfig, openPiModels } = await import("@pivot/host");
const host = await buildModels(await loadPivotConfig(), await openPiModels());
const model = host.models.getModel(host.mainModel.provider, host.mainModel.modelId);
if (!model) throw new Error("no model");

const triggerId = `9${Date.now()}`;
const card = `[trigger discord:pivot-dev:${triggerId}] from Kade in thread ${values.thread}\naddressed to Pivot: yes\n${values.shipped ? answerLine(values.thread!, true) : `answer: reply in thread ${values.thread}${variants.has("card") ? " (call the reply tool; text you write here is not delivered)" : ""}`}\n\n${values.text}`;
console.log(`model ${host.mainModel.provider}/${host.mainModel.modelId}; history ${values.history} = ${kept.length} messages of ${history.length}; system ${systemPrompt.length} chars`);

const tally = { reply: 0, textOnly: 0, silent: 0, other: 0 };
// With --shipped, reply and textOnly are both a delivered answer: reply posts it, the core posts the final text.
for (let i = 0; i < Number(values.n); i++) {
  const messages = [...kept, { role: "user", content: card, timestamp: Date.now() }];
  let verdict = "silent";
  let said = "";
  for (let step = 0; step < 5; step++) {
    const out: any = await host.models.completeSimple(model, { systemPrompt, messages, tools }, requestOptionsOf(host));
    messages.push(out);
    const calls = out.content.filter((p: any) => p.type === "toolCall");
    said = out.content.filter((p: any) => p.type === "text").map((p: any) => p.text).join("").trim();
    if (calls.some((c: any) => c.name === "reply")) { verdict = "reply"; said = calls.find((c: any) => c.name === "reply").arguments.text; break; }
    if (calls.some((c: any) => c.name === "done")) { verdict = "doneNoReply"; break; }
    if (calls.length === 0) { verdict = said ? "textOnly" : "silent"; if (!said) said = `stop=${out.stopReason} ${out.errorMessage ?? ""}`; break; }
    const acting = calls.find((c: any) => !(c.name in READ_RESULT) && c.name !== "read_ticket" && c.name !== "find_tickets");
    if (acting) { verdict = "other"; said = `${acting.name} ${JSON.stringify(acting.arguments).slice(0, 120)}`; break; }
    for (const c of calls) messages.push({ role: "toolResult", toolCallId: c.id, toolName: c.name, content: [{ type: "text", text: READ_RESULT[c.name] ?? "no ticket found" }], isError: false, timestamp: Date.now() });
  }
  // The shipped rule needs no second call: the text the run ended with is the answer, and `textOnly` is a delivered
  // answer. --nudge still measures what one corrective message would do to a wording that does not deliver it.
  if (values.nudge && verdict === "textOnly") {
    const nudge = `[pivot] Your last message was not delivered: text you write here reaches no one. Send your answer to trigger discord:pivot-dev:${triggerId} with the reply tool in thread ${values.thread} now.`;
    messages.push({ role: "user", content: nudge, timestamp: Date.now() });
    const out: any = await host.models.completeSimple(model, { systemPrompt, messages, tools }, requestOptionsOf(host));
    const r = out.content.find((p: any) => p.type === "toolCall" && p.name === "reply");
    const after = out.content.filter((p: any) => p.type === "text").map((p: any) => p.text).join("").trim();
    verdict = r ? "nudgedReply" : after === "" ? "nudgedSilent" : "nudgedFail";
    said = r ? r.arguments.text : out.content.map((p: any) => p.text ?? p.name).join(" ");
  }
  (tally as any)[verdict] = ((tally as any)[verdict] ?? 0) + 1;
  console.log(`run ${i + 1}: ${verdict.padEnd(8)} ${said.replace(/\s+/g, " ").slice(0, 110)}`);
}
console.log(`tally ${JSON.stringify(tally)}`);
