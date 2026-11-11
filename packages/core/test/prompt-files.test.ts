import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { builtinExecutorPrompt, createBuiltinExecutor } from "../src/builtin-executor.ts";
import { NUDGE_TEXT, SELF_CHECK_TEXT } from "../src/builtin-self-check.ts";
import { parseSections, readPrompt, readSections } from "../src/prompt-files.ts";
import * as messages from "../src/messages.ts";
import { MAIN_PROMPT } from "../src/messages.ts";
import { createCoreExtensions } from "../src/tools.ts";

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

// The core's wording was measured. A change to prompts/*.md must change these hashes in the same
// commit, so a wording change is always a visible, intended edit. Recompute with `node -e` over the exported constants.
const PINNED = {
  main: "f8fe2e382243629474cdd5591c925955967b4d3f8c89769e6dca4e7810d31d80",
  executor: "499ce864fe124ca8098dd81ea1bc59e3d95c4e4f9c7391c4833e09d1dbdae912",
  executorFanout: "fc9277794235f1ba243adf4b1853105c3f83e511bcd804b66723ae95dce16134",
  selfCheck: "c6087e6fe67f3015fcd82934c22417d0e42dede026883472a9220e5d014c75d6",
  nudge: "73992fbfbbcf43aced7bfb627329d2f11f5af727f96500ac637bee4b83f3f9fc",
  executorDescription: "3e28a2f9f58a51ef995f324d2276444657d0c772dc7a927d38e85fec3347fb20",
};

const TOOL_PINS: Record<string, string> = {
  create_ticket: "7f3ece23432368f8424424fb03d8b6371c8db1b185fc7a2aeec02b121f6da3fa",
  deliver: "01d6c8408b294b35a151dc627005bf5a749a298a55970ba03f6d0f388f7a0b51",
  reply: "74a4a5ea4fa24464207171ca5457a23767ff5e494f2f4c7422ccb5b6b2338f40",
  stop_ticket: "32512efcbad7fb4a1c6afe26193254aee7f03af95605082e4e67e17ede33f010",
  retry_ticket: "abf07ed3ca235575075b71d83e5ff9582aed628deab5f0783e78cc81ac74d8e4",
  list_tickets: "5109541ab50d6aba17754d5c99cd111d4f90166c9bed761b1ef897610f2017e5",
  read_ticket: "70e575420eba98f6a7899caa542af403823564be63d1672b5097f224130b4b5e",
  find_tickets: "9cf1b73d97637aa216b06f1c4a894c64091b6bfa610d882a1a0df75bf44b0cf9",
  read_health: "067ea58c111b651ebf38dfedce63951da03681a823084bf75abcc93eb9e03950",
  report: "fe676965943f7484a88a1d57b99522071cfe83a69f126ad6cd20f58a3134ae2e",
  progress: "2d5548bbbdb5de1662b1343be86a0300fc344658ca91435a198e78dee9bfe6e9",
  handback: "f3943da9abd7c04875ce0198b439cbbfde1ae93f553b5f5514020d58e3a2699f",
};

test("the core's prompt texts are exactly the pinned wording", () => {
  assert.equal(sha(MAIN_PROMPT), PINNED.main);
  assert.equal(sha(builtinExecutorPrompt(false)), PINNED.executor);
  assert.equal(sha(builtinExecutorPrompt(true)), PINNED.executorFanout);
  assert.equal(sha(SELF_CHECK_TEXT), PINNED.selfCheck);
});

// The nudge of the self-check loop and the description Main chooses an Executor by are prompt text like the rest: in a file,
// pinned, and read from that file rather than written beside it.
test("the self-check nudge and the built-in Executor's description are pinned wording from prompts/", () => {
  assert.equal(sha(NUDGE_TEXT), PINNED.nudge);
  assert.equal(NUDGE_TEXT, readPrompt("self-check-nudge.md"));
  const extension = createBuiltinExecutor({ workRoot: "/tmp/pivot-test-work", agentHome: "/tmp/pivot-test-home" });
  assert.equal(sha(extension.description), PINNED.executorDescription);
  assert.equal(extension.description, readPrompt("executor-description.md"));
});

test("every prompts/*.md file ends with one newline, has no carriage return and no trailing blank line", () => {
  const dir = new URL("../prompts/", import.meta.url);
  const names = readdirSync(dir).filter((name) => name.endsWith(".md"));
  assert.deepEqual(names.sort(), ["cards.md", "executor-description.md", "executor.md", "fanout-handback.md", "main.md", "self-check-nudge.md", "self-check.md"]);
  for (const name of names) {
    const text = readFileSync(new URL(name, dir), "utf8");
    assert.ok(text.endsWith("\n") && !text.endsWith("\n\n"), `${name} ends with exactly one newline`);
    assert.ok(!text.includes("\r"), `${name} has no carriage return`);
  }
});

test("every model-facing tool description is exactly the pinned wording and comes from prompts/tools/", () => {
  const extensions = createCoreExtensions(() => {
    throw new Error("not called");
  }, {} as never);
  const tools = [...(extensions.main as unknown as { tools: { name: string; description: string }[] }).tools, ...(extensions.executor as unknown as { tools: { name: string; description: string }[] }).tools];
  assert.deepEqual(tools.map((tool) => tool.name).sort(), Object.keys(TOOL_PINS).sort());
  for (const tool of tools) assert.equal(sha(tool.description), TOOL_PINS[tool.name], `${tool.name} description`);
  const files = readdirSync(new URL("../prompts/tools/", import.meta.url)).sort();
  assert.deepEqual(files, Object.keys(TOOL_PINS).map((name) => `${name}.md`).sort());
  for (const file of files) {
    const text = readFileSync(new URL(`../prompts/tools/${file}`, import.meta.url), "utf8");
    assert.ok(text.endsWith("\n") && !text.endsWith("\n\n") && !text.includes("\r"), `${file} ends with exactly one newline, no carriage return`);
  }
});

const CARD_PINS: Record<string, string> = {
  faultMsg: "d16a8b94b9fab77fa8f2141d2ee59bf5cbab56c15bae6c4b491c9205749ec2af",
  faultPlain: "cf6af00618e97b0d97de36d03d335fb77c21899e6f4233110902951bd5b06c59",
  handoverNotice: "ce549c074eebdfc05b8d31b53386494c0d3ee4a36a2ec172862d480168d48c1a",
  retryText: "26df74c7b297a610037b01674ce41aa06fe1d59611fbb222ced27f2f47296ca2",
  retryTextNone: "8597c14f0600bead1048c5be244aca70dc23c2ce6af7fedd4059ab9d47812ac7",
  retryFault: "cabe350a092363a5f69e100390713a29ac796a0f4d5ed89d9e472f10a09a2672",
  retrySwitch: "bbb718665251c1772bd78d885d455b1cb08f62fb508ac9291b5ad1a333457712",
  retrySwitchNone: "0faa2f57b91cc453fb6d57893042662ded25383648b699de275ecfedc007d52a",
  executorsLine: "0c5fb78b677adb52c0e39970b7bd15136e7ad86600155629f752a9b857d60909",
  openQuestions: "94d263ab939f8d3351d38e17d5b7b35e5dc29ffdd7ada0aa2cbf3853eeac4a3b",
  resumeCompleted: "9a82951e08cfe67f12f1a08f4108564919749d8e033794cf2aeb86a9aff20d86",
  resumeDropped: "3a48176339c6dde0eddedb2f3574aaad6fed4634b26291673ab60f10e0824d75",
  resumeFaulted: "f983ac3d61ab3148e30e5f5b1271876ee276b40ed0c2a898789f3f524f24af1b",
  answerText: "9a636e56a6d7a998d48cef4e22393daac7d61494d1f2265ec406d19528bd43e4",
  progressText: "07c7df6c2f960207e12c73d883d8879ba22b2e63e7add0f0b83e92219a390a50",
  progressTextBlocker: "6e44abdb29813d7cf54ff439ce6d0bfeb00a70951cdac5466de319284b5e7ff2",
};

test("the cards and notices Main and Executors read are exactly the pinned wording, with their values filled in", () => {
  const trigger = { source: { extension: "p", instance: "i" }, triggerId: "t1", threadKeys: ["p:thread"], author: { id: "u1", name: "Ann" }, text: "hello there", addressed: true, receivedAt: 0, raw: {} } as never;
  const questions = [{ id: "q1", text: "which  file?" }, { id: "q2", text: "ok?" }];
  const rendered: Record<string, string> = {
    faultMsg: messages.faultText("abc", "p:thread", "Title"),
    faultPlain: messages.faultText("abc", "p:thread", "Title", false),
    handoverNotice: messages.handoverNoticeText(trigger, "abc", "it fits"),
    retryText: messages.retryText({ text: "boom" }),
    retryTextNone: messages.retryText(undefined),
    retryFault: messages.retryFaultText(),
    retrySwitch: messages.retrySwitchText("do x", "it failed"),
    retrySwitchNone: messages.retrySwitchText("do x", undefined),
    executorsLine: messages.executorsLine([{ id: "a", description: "first" }, { id: "b", description: "second" }], "b"),
    openQuestions: messages.openQuestionsLine(questions),
    resumeCompleted: messages.resumeText(trigger, "completed"),
    resumeDropped: messages.resumeText(trigger, "dropped"),
    resumeFaulted: messages.resumeText(trigger, "faulted"),
    answerText: messages.answerText(trigger, questions),
    // S10: a heartbeat's words, with elapsed time and a blocker.
    progressText: messages.progressText({ step: "running the checks", detail: "npm test" }, 6 * 60_000),
    progressTextBlocker: messages.progressText({ step: "waiting for CI", detail: "gh run watch", blocker: "the runner" }, 40 * 60_000),
  };
  for (const [name, text] of Object.entries(rendered)) assert.equal(sha(text), CARD_PINS[name], name);
});

test("parseSections keys each section by its heading and trims the text; a repeated or empty section fails", () => {
  assert.deepEqual(parseSections("## a\n one \n\n## b\ntwo\nlines\n", "x.md"), { a: "one", b: "two\nlines" });
  assert.throws(() => parseSections("## a\none\n## a\ntwo\n", "x.md"), /appears twice/);
  assert.throws(() => parseSections("## a\n\n## b\ntwo\n", "x.md"), /is empty/);
});

test("cards.md loads with the twelve sections the messages use", () => {
  assert.equal(Object.keys(readSections("cards.md")).length, 12);
  assert.throws(() => readSections("no-such-file.md"));
});
