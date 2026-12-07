import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { openingMessageId, ticketIdOf } from "../src/ids.ts";
import { createMemoryClaimStore } from "@pivot/extension-api/testing";
import { builtinExecutorExtension, builtinExecutorPrompt, createBuiltinExecutor } from "../src/builtin-executor.ts";
import { SELF_CHECK_TEXT } from "../src/builtin-self-check.ts";
import { call, CONSOLE_SOURCE, consoleTrigger, mainThatAnswersInText, observedTelemetry, parseTrigger, say, scripted, withPivot, workDirEnv } from "./kit.ts";

// Pinned literally: the built-in Executor's prompt is what it is today, byte for byte. A change to this string,
// intended or not, fails this test; update it only as a deliberate, reviewed wording change.
const PROMPT =
  "You are a Pivot Executor Session. You do the work of one Ticket in your working directory with the shell and file tools.\n" +
  "The person reads only what you send through the `report` tool.\n" +
  "Your first progress call names the deliverable and the observable condition that ends the work; work until that condition holds.\n" +
  "Do not stop to ask about a step the brief already covers and that can be undone. Ask a person only for a decision that cannot be undone or that changes what they get.\n" +
  "At each milestone call progress with its evidence: the command you ran and its result.\n" +
  "Before you start, read the skills, tools, scripts and reference docs provided for the work (those the request names, the skills listed with it, and what ships beside the work), and follow their procedure: they can define what a correct answer is.\n" +
  "Read, create and change files with the read, write and edit tools, wherever the file is, inside or outside the Ticket directory. Use bash for commands (git, builds, tests, searches), not to print or rewrite a file with cat, sed, printf or a heredoc.\n" +
  "When a brief asks for a plan instead of the work, report the plan as one table and write no code: step, branch, scope (files or areas), depends on, done when.\n" +
  "\n" +
  "You are working on one Ticket. When you believe the work is done, run your own checks first: run the commands,\n" +
  "read the files, or run the tests that show the result is right.\n" +
  "Then call the `report` tool with state \"ready\", a short summary a person can read as `text`, and what you checked\n" +
  "(commands run and their results) as `evidence`.\n" +
  "If a person's answer would let you continue, call `report` with state \"progress\" and `question` set to what you need to know,\n" +
  "and keep working on whatever does not depend on it. Never call `ready` while a question is open.\n" +
  "Use state \"blocked\" only when nothing more can happen until a person answers; send the same `question` with it.\n" +
  "Use state \"idle\" only when there is truly nothing left to do.\n" +
  "Answers arrive as messages that name a question id; continue with them. Call `report` with `withdraw` listing the id of a question you no longer need answered.\n" +
  "If you cannot do the work, call `report` with state \"failed\" and say why. Never end a run without calling `report`.\n" +
  "If the person asks you to drop the work, or it should not be done, call `report` with state \"dropped\" and say why.";

test("the built-in Executor's prompt is today's text, byte for byte", () => {
  assert.equal(builtinExecutorPrompt(), PROMPT);
});

const OPTIONS = { timeout: 30_000 };

async function inTempDir(body: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "pivot-builtin-"));
  try {
    await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("with no extension at all, a Trigger runs a Ticket on the built-in Executor and Main answers in text with zero Receipts", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const main = mainThatAnswersInText();
    const exec = scripted((last) =>
      last.role === "toolResult" ? say("finished") : call("report", { state: "ready", text: "hello.txt written", evidence: "cat hello.txt printed hi" }),
    );
    const telemetry = observedTelemetry();
    const ticketId = ticketIdOf(CONSOLE_SOURCE, "m1", 0);
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    await withPivot({ main, exec, builtin, env: workDirEnv, telemetry, messengerless: true }, async ({ core, probe, execFaux }) => {
      await core.receive(consoleTrigger("m1", "please write hello.txt"));
      await telemetry.waitEnded("pivot.ticket");
      await probe.mainIdle();

      const messages = await probe.mainMessages();
      assert.ok(
        messages.some((message) => message.role === "assistant" && message.text.includes("The result: hello.txt written")),
        "the result text is in the Main conversation",
      );
      assert.equal(messages.filter((message) => message.text.startsWith("[report ticket ") && message.text.includes("hello.txt written")).length, 1);
      assert.deepEqual(await probe.pendingReceipts(), [], "no Receipt is pending");
      // A messengerless source: nothing could ever send a start notice, so no Receipt for one exists (the held opening
      // line of a Ticket is written only when a Channel could send it).
      assert.equal(await core.read({ kind: "receipt", messageId: openingMessageId(ticketId) }), undefined, "no opening Receipt exists");

      const view = await core.read({ kind: "ticket", ticketId });
      assert.equal(view?.stage, "completed");
      assert.equal(view?.outcome?.text, "hello.txt written");
      assert.equal(view?.outcome?.evidence, "cat hello.txt printed hi");
      assert.equal(await probe.sealed(ticketId), true, "the Executor conversation is sealed");
      const entries = (await core.entries({ conversation: { ticketId } })).items;
      assert.ok(entries.some((entry) => entry.kind === "tool_result" && entry.tool === "report" && entry.text.includes("report accepted")), "the Report tool result is committed before the Executor stops");
      assert.equal(execFaux.state.callCount, 1, "no Executor model request after the accepted ready Report");
      assert.ok(existsSync(join(builtin.workRoot, ticketId)), "the host's ExecutionEnv mapping made the Ticket's work directory");
    });
  });
});

test("a second terminal Report tool call explains why it was ignored", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const exec = scripted(() => fauxAssistantMessage([
      fauxToolCall("report", { state: "ready", text: "first result" }),
      fauxToolCall("report", { state: "ready", text: "replacement result" }),
    ], { stopReason: "toolUse" }));
    const telemetry = observedTelemetry();
    const ticketId = ticketIdOf(CONSOLE_SOURCE, "m1", 0);
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    await withPivot({ main: mainThatAnswersInText(), exec, builtin, env: workDirEnv, telemetry, messengerless: true }, async ({ core }) => {
      await core.receive(consoleTrigger("m1", "please write hello.txt"));
      await telemetry.waitEnded("pivot.ticket");

      const entries = (await core.entries({ conversation: { ticketId } })).items;
      const results = entries.flatMap((entry) => entry.kind === "tool_result" && entry.tool === "report" ? [entry.text] : []);
      assert.equal(results.length, 2);
      assert.ok(results.some((result) => result.includes("report ignored; the period's result is already recorded")));
    });
  });
});

test("the built-in Executor's shell has HOME at the agent home and inherits no process secret", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    const main = mainThatAnswersInText();
    const exec = scripted((last, index) => {
      if (index === 0) return call("bash", { command: `printf '%s|%s' "$HOME" "\${PIVOT_TEST_SECRET-unset}"` });
      if (index === 1) return call("report", { state: "ready", text: "probed", evidence: last.text });
      return say("finished");
    });
    const telemetry = observedTelemetry();
    const ticketId = ticketIdOf(CONSOLE_SOURCE, "m1", 0);
    process.env.PIVOT_TEST_SECRET = "must-not-leak";
    try {
      await withPivot({ main, exec, builtin, env: workDirEnv, telemetry, messengerless: true }, async ({ core, probe }) => {
        await core.receive(consoleTrigger("m1", "probe the shell"));
        await telemetry.waitEnded("pivot.ticket");
        await probe.mainIdle();
        const evidence = (await core.read({ kind: "ticket", ticketId }))?.outcome?.evidence ?? "";
        assert.ok(evidence.includes(`${builtin.agentHome}|unset`), `the shell saw ${JSON.stringify(evidence)}`);
        assert.ok(!evidence.includes("must-not-leak"));
      });
    } finally {
      delete process.env.PIVOT_TEST_SECRET;
    }
  });
});

// allow-comment: bench briefs dropped a spec and added constraints (results/why-not-done, 2026-11-26); the message must survive
test("the person's message reaches the Executor byte for byte beside Main's brief, with Main's assumptions labelled and the start notes", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const request = "S3FIFO with the ghost queue: it holds only small-queue evictions, sized main_cap.\n  Read /app/data/trace.csv and https://example.com/spec.md.\t\nDone when `pytest` passes.  ";
    const main = scripted((last) => {
      if (last.role === "toolResult") return say("started");
      const trigger = parseTrigger(last.text);
      if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: "implement S3FIFO", assumptions: "no ghost queue is needed" });
      return say("ok");
    });
    const exec = scripted((last) => (last.role === "toolResult" ? say("finished") : call("report", { state: "ready", text: "done", evidence: "pytest passed" })));
    const telemetry = observedTelemetry();
    const note = "Skills available for this work.\n- s3fifo: the cache policy (/skills/s3fifo/SKILL.md)";
    const lead = "Read the pstack-tdd skill (/skills/pstack-tdd/SKILL.md) first and follow its procedure.";
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home"), assignmentNotes: [async () => ({ text: note }), async () => ({ lead }), async () => undefined] };
    await withPivot({ main, exec, builtin, env: workDirEnv, telemetry, messengerless: true }, async ({ core, probe }) => {
      await core.receive(consoleTrigger("m1", request));
      await telemetry.waitEnded("pivot.ticket");
      await probe.mainIdle();
      const first = exec.calls[0]!.text;
      assert.ok(first.startsWith(`${lead}\n\nimplement S3FIFO\n`), "a lead line opens the message, then Main's brief, as before");
      assert.ok(first.includes(`<<<\n${request}\n>>>`), "the message follows it, byte for byte");
      assert.ok(first.includes("Files and links the message names: /app/data/trace.csv, https://example.com/spec.md"));
      const assumptions = first.indexOf("Main's assumptions");
      assert.ok(first.indexOf(">>>") < assumptions && assumptions < first.indexOf("no ghost queue is needed"), "Main's assumptions come last, labelled as Main's");
      assert.ok(first.includes(`\n\n${note}\n\n`), "the start note follows, unchanged");
      assert.ok(first.endsWith(SELF_CHECK_TEXT), "the self-check still closes the message");
    });
  });
});

test("opening a core with neither an Executor entry nor a built-in Executor fails", OPTIONS, async () => {
  await assert.rejects(withPivot({ main: scripted(() => say("ok")), messengerless: true }, async () => {}), /No Executor/);
});

// pi's tool snippets and guidelines reach the Executor for the coding tools it is offered, and nothing of a tool it is not.
test("the built-in Executor's prompt names its offered coding tools in pi's words, and only those", async () => {
  const sections = builtinExecutorExtension().sections ?? [];
  const render = async (key: string, tools: readonly string[]) =>
    sections.find((s) => s.key === key)!.render({ agent: { tools: tools.map((name) => ({ name })) } } as never, {} as never);
  assert.equal(await render("preamble", []), EXECUTOR_PREAMBLE);
  assert.equal(await render("tools", ["report", "write", "read"]), "- read: Read file contents\n- write: Create or overwrite files");
  assert.equal(
    await render("rules", ["report", "write", "read"]),
    "- Use read to examine files instead of cat or sed.\n" +
      "- To look at a file's contents, call read, not cat, head, tail or sed -n through bash; read only the range you need, and several reads in one turn are fine. Keep bash for git, builds, tests and searches.\n" +
      "- Use write only for new files or complete rewrites.",
  );
  assert.equal(await render("tools", ["report"]), undefined);
  // pi's own "Use bash for file operations" is left out; bash has two Pivot rules, one about what happens to a command
  // that outlives its call and one about how to search, and both roles get them because the runner is one.
  const bashRules = String(await render("rules", ["bash"]));
  assert.match(bashRules, /^- A command that outlives its call keeps running as a background job/);
  assert.match(bashRules, /\n- Search text with rg, which skips what \.gitignore lists/);
  assert.doesNotMatch(String(await render("rules", ["read", "write"])), /\brg\b/);
});

const EXECUTOR_PREAMBLE =
  "You are a Pivot Executor, a coding assistant running inside Pivot, a coding agent harness, doing the work of one Ticket. Inspect files, run commands, and modify code to get it done.";
const MAIN_PREAMBLE =
  "You are Pivot Main, a coding assistant running inside Pivot, a coding agent harness, that answers people and hands their work to Pivot Executors as Tickets. Use the tools below to inspect files and run commands when that helps you answer or route a message; work a person asks for goes to a Ticket.";

// The owner, 2026-12-04: Main gets the same tool sections, under a preamble of its own.
test("Main's prompt names its offered coding tools in the same words, under Main's own preamble", async () => {
  const { createCoreExtensions } = await import("../src/tools.ts");
  const sections =
    createCoreExtensions(() => {
      throw new Error("unused");
    }, {} as never).main.sections ?? [];
  const render = async (key: string, tools: readonly string[]) =>
    sections.find((s) => s.key === key)?.render({ agent: { tools: tools.map((name) => ({ name })) } } as never, {} as never);
  assert.equal(await render("preamble", []), MAIN_PREAMBLE);
  assert.equal(await render("tools", ["reply", "edit", "bash"]), "- bash: Execute bash commands (ls, grep, find, etc.)\n- edit: Make precise file edits with exact text replacement, including multiple disjoint edits in one call");
  assert.match(String(await render("rules", ["read"])), /^- Use read to examine files instead of cat or sed\./);
});

// A later Assignment says only what is new, unless a compaction folded away the message that carried the brief: then the
// brief comes back with it (re0 §4-3, after dsh-superagent's `sessions.holds`), and it is asked of what the model reads, so
// an Assignment that restored it counts and a Ticket moved to another Executor, whose retry text carries it, is not told twice.
test("a later Assignment sends the Ticket's first brief again only when the conversation no longer reads it", OPTIONS, async () => {
  const executor = createBuiltinExecutor({ workRoot: "/tmp/pivot-work", agentHome: "/tmp/pivot-home" });
  let context: string[] = [];
  const sent: string[] = [];
  const handle = {
    core: { report: async () => {}, progress: async () => ({}) as never },
    workDir: "/tmp/pivot-work/t1",
    ticketId: "t1",
    claim: createMemoryClaimStore(),
    conversation: {
      async submit(input: string) {
        sent.push(input);
        context.push(input);
        return { outcome: Promise.resolve({ status: "aborted" as const, reported: false }) };
      },
      async reads(text: string) {
        return context.some((message) => message.includes(text));
      },
    },
  };
  const start = async (number: number, firstBrief?: string): Promise<string> => {
    await executor.start({ ticketId: "t1", reason: number === 1 ? "start" : "retry", number, brief: number === 1 ? "the original request" : `retry ${number}`, ...(firstBrief === undefined ? {} : { firstBrief }) }, handle);
    await executor.whenIdle();
    return sent.at(-1)!;
  };
  assert.equal((await start(1)).startsWith("the original request\n\n"), true, "the first Assignment is just its brief");
  const second = await start(2, "the original request");
  assert.equal(second.startsWith("retry 2\n\n"), true, "the brief is still read: only what is new");
  assert.equal(second.includes("the original request"), false);
  context = ["SUMMARY"];
  const third = await start(3, "the original request");
  assert.match(third, /the original request[\s\S]*retry 3/, "the brief is gone from what the model reads: the first brief, then what is new");
  const fourth = await start(4, "the original request");
  assert.equal(fourth.startsWith("retry 4\n\n"), true, "the third Assignment restored it: not told again");
  // A retry that moves the Ticket to this Executor starts a fresh conversation, and its text already carries the brief.
  context = [];
  await executor.start({ ticketId: "t1", reason: "retry", number: 5, brief: "A first attempt failed.\n\nthe original request", firstBrief: "the original request" }, handle);
  await executor.whenIdle();
  assert.equal(sent.at(-1)!.split("the original request").length - 1, 1, "the brief the retry text carries is not sent a second time");
});
