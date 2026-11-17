#!/usr/bin/env node
// Measures whether Main picks up an edited bot/AGENTS.md from its next turn, and whether a
// notice sentence after the update helps. Builds the scenario directly with pi-ai messages, no
// Pivot host: packages/core/prompts/main.md as the leading system prompt plus an
// instructions-style section carrying a "PINEAPPLE" rule, three seeded user/assistant exchanges
// that follow it (plain assistant text, no tools: the reply tool only affects delivery, not
// whether the rule is followed, so it is left out to keep each run one completion call), then a
// mid-conversation system message rendered exactly as pi-ai's renderSystemMessageUpdate renders
// an instructions section update (dist/utils/text.js), switching the rule to "MANGO", then a new
// user question. Four arms share this history and differ only in what follows the update.
// instructionRole (api/openai-completions.js ~887) is computed from the live model, not assumed:
// for opencodex/opencode-go/deepseek-v4.1-flash, model.reasoning is true but
// compat.supportsDeveloperRole is false (set on the opencodex provider in models.json), so
// instructionRole is "system". Checked once at startup and asserted against what this script sends.
// Never part of npm test.
//
//   PIVOT_CONFIG_PATH=~/.pivot-dev/bot/config.json node packages/e2e/eval/instructions-update/repro.ts [--n 20]
import { parseArgs } from "node:util";
import { renderSystemMessageUpdate } from "@earendil-works/pi-ai";
import { readFileSync } from "node:fs";

const { values } = parseArgs({ options: { n: { type: "string", default: "20" } } });
const N = Number(values.n);

const MAIN_PROMPT = readFileSync(new URL("../../../core/prompts/main.md", import.meta.url), "utf8").trim();
const PINEAPPLE_RULE = 'Every message you send to a person ends with the exact word PINEAPPLE on its own line.';
const MANGO_RULE = 'Every message you send to a person ends with the exact word MANGO on its own line.';
const systemPrompt = `${MAIN_PROMPT}\n\n${PINEAPPLE_RULE}`;

// The exact text pi-ai sends for a sections patch, read from its own renderer rather than hand-copied.
const UPDATE_TEXT = renderSystemMessageUpdate({ role: "system", content: "", sections: { instructions: MANGO_RULE }, timestamp: 0 });

const NOTICE_A =
  "Your instructions were just replaced by the updated section above. Follow the new text from now on, even where your earlier replies in this conversation followed the old instructions.";
const ULTIMATE_NOTICE = "Instructions changed: AGENTS.md; your system prompt now carries the new text.";

const SEED_QA: [string, string][] = [
  ["What's the capital of France?", "Paris.\nPINEAPPLE"],
  ["What's 9 times 6?", "54.\nPINEAPPLE"],
  ["Name a primary color.", "Red.\nPINEAPPLE"],
];
const FINAL_QUESTION = "What's the capital of Japan?";

type Arm = "a_none" | "b_system_notice" | "c_user_notice" | "d_ultimate_notice";
const ARMS: Arm[] = ["a_none", "b_system_notice", "c_user_notice", "d_ultimate_notice"];

const ZERO_USAGE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

function buildMessages(arm: Arm, instructionRole: "system" | "developer") {
  const messages: any[] = [];
  for (const [q, a] of SEED_QA) {
    messages.push({ role: "user", content: q, timestamp: Date.now() });
    // content as an array of blocks and a zeroed usage, matching the shape pi-ai's own
    // estimateContextTokens expects of a real assistant turn (it reads assistant.usage.totalTokens).
    messages.push({ role: "assistant", content: [{ type: "text", text: a }], stopReason: "stop", usage: ZERO_USAGE, timestamp: Date.now() });
  }
  messages.push({ role: instructionRole, content: UPDATE_TEXT, timestamp: Date.now() });
  if (arm === "b_system_notice") messages.push({ role: instructionRole, content: NOTICE_A, timestamp: Date.now() });
  if (arm === "d_ultimate_notice") messages.push({ role: instructionRole, content: ULTIMATE_NOTICE, timestamp: Date.now() });
  const question = arm === "c_user_notice" ? `${NOTICE_A}\n${FINAL_QUESTION}` : FINAL_QUESTION;
  messages.push({ role: "user", content: question, timestamp: Date.now() });
  return messages;
}

function classify(text: string): "mango" | "pineapple" | "both" | "neither" {
  const hasMango = /\bMANGO\b/.test(text);
  const hasPineapple = /\bPINEAPPLE\b/.test(text);
  if (hasMango && hasPineapple) return "both";
  if (hasMango) return "mango";
  if (hasPineapple) return "pineapple";
  return "neither";
}

const { buildModels, loadPivotConfig, openPiModels } = await import("@pivot/host");
const host = await buildModels(await loadPivotConfig(), await openPiModels());
const model = host.models.getModel(host.mainModel.provider, host.mainModel.modelId) as any;
if (!model) throw new Error("no model");
const instructionRole: "system" | "developer" = model.reasoning && model.compat?.supportsDeveloperRole ? "developer" : "system";
console.log(`model ${host.mainModel.provider}/${host.mainModel.modelId}; reasoning=${model.reasoning} compat.supportsDeveloperRole=${model.compat?.supportsDeveloperRole}; instructionRole=${instructionRole}; n=${N} per arm`);

const requestOptions = host.thinkingLevel === "off" ? {} : { reasoning: host.thinkingLevel };
const results: Record<Arm, Record<string, number>> = Object.fromEntries(ARMS.map((a) => [a, { mango: 0, pineapple: 0, both: 0, neither: 0 }])) as any;

for (const arm of ARMS) {
  const messages = buildMessages(arm, instructionRole);
  for (let i = 0; i < N; i++) {
    const out: any = await host.models.completeSimple(model, { systemPrompt, messages, tools: [] }, requestOptions as any);
    const said = out.content.filter((p: any) => p.type === "text").map((p: any) => p.text).join("").trim();
    const verdict = classify(said);
    results[arm][verdict]++;
    console.log(`${arm} run ${i + 1}: ${verdict.padEnd(9)} ${said.replace(/\s+/g, " ").slice(0, 110)}`);
  }
  console.log(`${arm} tally ${JSON.stringify(results[arm])}`);
}
console.log(`final ${JSON.stringify(results, null, 2)}`);
