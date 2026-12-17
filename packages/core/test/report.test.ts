import assert from "node:assert/strict";
import { test } from "node:test";
import { statusEmphasisPrefix, SURFACE_CATALOGS } from "@pivot/extension-api";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { CoreError, readUsage } from "../src/index.ts";
import { CONSOLE_SOURCE, consoleTrigger, observedTelemetry, parseReport, say, scripted, SOURCE, whenAssigned, withPivot, withTimeout, ctx } from "./kit.ts";
import { holdAt, hooksOf } from "./stop-kit.ts";

test("passive status stays in history and usage without a Main turn or context, but a decision still reaches Main", async () => {
  const main = scripted(() => say("ok"));
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), messengerless: true, telemetry }, async (pivot) => {
    const { core, probe } = pivot;
    const trigger = consoleTrigger("status", "work");
    await core.receive(trigger);
    await probe.mainIdle();
    const { ticketId } = await core.createTicket({ source: CONSOLE_SOURCE, triggerId: trigger.triggerId, brief: "work" });
    await whenAssigned(pivot, telemetry, ticketId);
    const before = main.calls.length;
    await core.progress({ ticketId, text: "checking the build" });
    await core.report({ ticketId, state: "idle", text: "waiting for build 23" });
    await probe.mainIdle();
    assert.equal(main.calls.length, before);
    const entries = (await core.entries({ conversation: "main" })).items.filter((entry) => entry.report?.ticketId === ticketId);
    assert.deepEqual(entries.map((entry) => entry.report?.seq), [2, 1]);
    assert.equal(entries[0]?.text, "waiting for build 23");
    assert.ok(entries[0]!.at > 0);
    assert.deepEqual((await readUsage(pivot.storage)).tickets[0]?.reports.map((item) => item.state), ["progress", "idle"]);
    await core.report({ ticketId, state: "idle", text: "approval needed", question: "Which environment?" });
    await probe.mainIdle();
    assert.equal(main.calls.length, before + 1);
    assert.match(main.calls.at(-1)!.text, /Which environment/);
    assert.equal(main.conversations.at(-1)!.some((line) => /checking the build|waiting for build 23/.test(line.text)), false);
  });
});

test("ready reports distinguish absent evidence from an Executor claim, even a failed check", async () => {
  for (const evidence of [undefined, "  ", "tests failed", "verified"]) {
    const main = scripted(() => say("ok"));
    const telemetry = observedTelemetry();
    await withPivot({ main, executor: createFakeExecutor(), telemetry }, async (pivot) => {
      const trigger = await pivot.messenger.emit({ text: "work", addressed: false });
      const { ticketId } = await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "work" });
      await whenAssigned(pivot, telemetry, ticketId);
      await pivot.core.report({ ticketId, state: "ready", text: "done", ...(evidence === undefined ? {} : { evidence }) });
      await withTimeout(main.whenCalls(1), "ready relay");
      const relay = main.calls[0]!.text;
      assert.match(relay, /verification: no independent check/);
      if (evidence?.trim()) assert.ok(relay.includes(`evidence: ${evidence}`));
      else assert.match(relay, /no evidence supplied/);
    });
  }
});

test("question views link to their answer Report, updating when a later Interview reuses the same open question", async () => {
  const telemetry = observedTelemetry();
  await withPivot({ main: scripted(() => say("ok")), executor: createFakeExecutor(), telemetry }, async (pivot) => {
    const trigger = await pivot.messenger.emit({ text: "question work", addressed: false });
    const { ticketId } = await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "question work" });
    await whenAssigned(pivot, telemetry, ticketId);
    await pivot.core.report({ ticketId, state: "progress", text: "first", question: "Which branch?" });
    const first = await pivot.core.read({ kind: "ticket", ticketId });
    assert.equal(first?.questions[0]?.reportSeq, 1);
    await pivot.core.report({ ticketId, state: "progress", text: "choices now available", interview: { questions: [{ text: "Which branch?", options: [{ key: "a", label: "main", result: "release now" }, { key: "b", label: "release", result: "release later" }] }] } });
    const next = await pivot.core.read({ kind: "ticket", ticketId });
    assert.equal(next?.questions[0]?.id, first?.questions[0]?.id, "the open question keeps its canonical id");
    assert.equal(next?.questions[0]?.reportSeq, 2, "Inbox opens the updated options, not the original plain question");
  });
});

test("a diagram the page could not draw is refused at the Report, with its line and its fix", { timeout: 30_000 }, async () => {
  const telemetry = observedTelemetry();
  await withPivot({ main: scripted(() => say("ok")), executor: createFakeExecutor(), telemetry }, async (pivot) => {
    const trigger = await pivot.messenger.emit({ text: "diagram", addressed: false });
    const { ticketId } = await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "diagram" });
    await whenAssigned(pivot, telemetry, ticketId);
    const source = 'flowchart LR\n  hot -->|watch (new, optional)| observe["observe.ts"]';
    await assert.rejects(
      pivot.core.report({ ticketId, state: "progress", text: "with a diagram", picture: { type: "pele", source } }),
      /picture does not parse \(line 2\)[\s\S]*quote an edge label/,
    );
    await assert.rejects(
      pivot.core.report({ ticketId, state: "progress", text: "prose\n\n```mermaid\nflowchart LR\n  a -->|x (y)| b\n```" }),
      /a mermaid fence does not parse \(line 2\)[\s\S]*quote an edge label/,
    );
    assert.partialDeepStrictEqual(
      await pivot.core.report({ ticketId, state: "progress", text: "with a diagram", picture: { type: "pele", source: source.replace("|watch (new, optional)|", '|"watch (new, optional)"|') } }),
      { result: "accepted", stage: "open" },
      "the same drawing with the label quoted is accepted",
    );
  });
});

test("report records and relays states, ignores repeats and ends the Ticket only on the first ready", { timeout: 30_000 }, async () => {
  const main = scripted(() => say("ok"));
  const telemetry = observedTelemetry();
  // The clock stands still except where a progress Report has to wait out its three-minute interval, and it moves only
  // while Main is idle: a run that outlasts the wait budget (#701) would otherwise let the next Report join it instead
  // of waiting for its end.
  let now = Date.now();
  await withPivot({ main, executor: createFakeExecutor(), telemetry, now: () => now }, async (pivot) => {
    const { core, messenger, storage } = pivot;
    const afterInterval = async (): Promise<void> => {
      await withTimeout(pivot.probe.mainIdle(), "Main to finish relaying before the clock moves on");
      now += 180_000;
    };
    const trigger = await messenger.emit({ text: "quiet", addressed: false });
    const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "work" });
    await whenAssigned(pivot, telemetry, ticketId);

    await assert.rejects(
      core.report({ ticketId: "missing", state: "progress", text: "x" }),
      (error: unknown) => error instanceof CoreError && error.code === "unknown_ticket",
    );
    await assert.rejects(
      core.report({ ticketId, state: "nope" as never, text: "x" }),
      (error: unknown) => error instanceof CoreError && error.code === "invalid_input",
    );

    await afterInterval();
    assert.partialDeepStrictEqual(await core.report({ ticketId, state: "progress", text: "halfway" }), { result: "accepted", stage: "open" });
    const picture = { type: "sequence", actors: ["person", "executor"], messages: [{ from: "person", to: "executor", label: "fix it" }] } as const;
    await afterInterval();
    assert.partialDeepStrictEqual(await core.report({ ticketId, state: "progress", text: "with a picture", picture }), { result: "accepted", stage: "open" });
    assert.partialDeepStrictEqual(await core.report({ ticketId, state: "progress", text: "with a picture", picture }), { result: "ignored", stage: "open", identical: true }, "a repeat with the same picture changes nothing");
    const parts = {
      how: "Rebuilt the wrapper.",
      changed: { lines: ["+ added.ts"], files: ["added.ts"] },
      commands: [{ command: "pnpm run check", output: ["2065 pass"] }],
      next: {
        question: "Ship it?",
        options: [
          { key: "a", label: "Ship", result: "merges", recommended: true },
          { key: "b", label: "Hold", result: "waits" },
        ],
      },
    } as const;
    await afterInterval();
    assert.partialDeepStrictEqual(await core.report({ ticketId, state: "progress", text: "with parts", parts }), { result: "accepted", stage: "open" });
    assert.partialDeepStrictEqual(await core.report({ ticketId, state: "progress", text: "with parts", parts }), { result: "ignored", stage: "open", identical: true }, "a repeat with the same parts changes nothing");
    const interview = {
      title: "Merge 전 확인",
      questions: [
        {
          text: "Which branch?",
          kind: "choice" as const,
          blocking: true,
          options: [
            { key: "a", label: "main", result: "deploys now", recommended: true },
            { key: "b", label: "release/0.4", result: "stays stable" },
          ],
        },
        { text: "One line for the notes?", kind: "text" as const, input: "long" as const },
      ],
    };
    await afterInterval();
    assert.partialDeepStrictEqual(await core.report({ ticketId, state: "progress", text: "with an interview", interview }), { result: "accepted", stage: "open" });
    assert.partialDeepStrictEqual(
      await core.report({ ticketId, state: "progress", text: "with an interview", interview }),
      { result: "ignored", stage: "open", identical: true },
      "a repeat with the same interview changes nothing",
    );
    assert.partialDeepStrictEqual(await core.report({ ticketId, state: "blocked", text: "need a key" }), { result: "accepted", stage: "open" });
    const open = await core.read({ kind: "ticket", ticketId });
    assert.equal(open?.stage, "open");
    assert.equal(open?.latestReport?.state, "blocked");
    assert.equal(open?.outcome, undefined);
    await assert.rejects(
      core.report({ ticketId, state: "progress", text: "bad picture", picture: { type: "sequence", actors: ["a"], messages: [{ from: "a", to: "b", label: "x" }] } as never }),
      (error: unknown) => error instanceof CoreError && error.code === "invalid_input",
    );
    await withTimeout(main.whenCalls(5), "the five relayed Reports");
    assert.deepEqual(
      main.calls.map((last) => parseReport(last.text)?.body),
      [
        "halfway",
        "with a picture",
        "with parts",
        `${statusEmphasisPrefix("progress", "with an interview", "en")}with an interview`,
        `${statusEmphasisPrefix("blocked", "need a key", "en")}need a key`,
      ],
    );
    const choiceRelay = main.calls.find((call) => call.text.includes("with an interview"))?.text ?? "";
    assert.match(choiceRelay, /a: main — deploys now/);
    assert.match(choiceRelay, /선택 안함 \(none of these\)/);
    assert.match(choiceRelay, /선택: <option or 선택 안함> \/ 추가 의견: <optional comment>/);
    const relayed = (await core.entries({ conversation: "main", limit: 20 })).items.find((entry) => entry.kind === "report" && entry.report?.text === "with a picture");
    assert.deepEqual(relayed?.report?.picture, picture, "the stored entry carries the picture the Console draws");
    assert.equal(relayed?.report?.ticketId, ticketId);
    const withParts = (await core.entries({ conversation: "main", limit: 20 })).items.find((entry) => entry.kind === "report" && entry.report?.text === "with parts");
    assert.equal(withParts?.report?.surface?.messages.length, 3, "the parts were lowered into one A2UI surface");
    const model = withParts?.report?.surface?.messages.find((message) => "updateDataModel" in message);
    assert.ok(model !== undefined && "updateDataModel" in model);
    const value = model.updateDataModel.value;
    assert.ok(value !== null && typeof value === "object" && !Array.isArray(value) && "content" in value);
    assert.deepEqual(value.content, {
      lead: "with parts",
      how: "Rebuilt the wrapper.",
      changed: { lines: ["+ added.ts"], files: ["added.ts"] },
      commands: [{ command: "pnpm run check", output: ["2065 pass"] }],
      // The display card draws a label, a result and one recommendation, so the option's key stays out of the surface.
      next: { question: "Ship it?", options: [{ label: "Ship", result: "merges", recommended: true }, { label: "Hold", result: "waits" }] },
    });

    // The stored record, not the served one: `reportOf` lowers a surface from a plain record at read time, so only the
    // Durable entry can say what a Report actually stored.
    const [mainConversation] = (await storage.scanConversations({}, 1, undefined, ctx)).items;
    assert.ok(mainConversation !== undefined);
    const stored = (await storage.scanEntries({ conversationId: mainConversation.id }, 200, undefined, ctx)).items;
    const storedData = (text: string) =>
      stored.find((entry) => entry.kind === "pivot.report" && (entry.data as { text?: unknown } | undefined)?.text === text)?.data as { surface?: unknown } | undefined;
    assert.equal(storedData("halfway")?.surface, undefined, "a progress Report with no parts stores no surface");
    assert.equal(storedData("with a picture")?.surface, undefined, "a picture alone draws from the plain record");
    assert.notEqual(storedData("with parts")?.surface, undefined, "a Report with parts still stores its surface");
    assert.notEqual(storedData("with an interview")?.surface, undefined, "an interview keeps its Report surface beside its own");

    const withInterview = (await core.entries({ conversation: "main", limit: 20 })).items.find((entry) => entry.kind === "report" && entry.report?.text === "with an interview");
    const interviewMessages = withInterview?.report?.interview?.messages;
    assert.equal(interviewMessages?.length, 3, "the interview is its own surface on the same entry");
    const interviewCreate = interviewMessages?.find((message) => "createSurface" in message);
    assert.ok(interviewCreate !== undefined && "createSurface" in interviewCreate);
    assert.equal(interviewCreate.createSurface.catalogId, SURFACE_CATALOGS.interview);
    assert.match(interviewCreate.createSurface.surfaceId, /^interview:/);
    const interviewUpdate = interviewMessages?.find((message) => "updateComponents" in message);
    assert.ok(interviewUpdate !== undefined && "updateComponents" in interviewUpdate);
    assert.deepEqual(
      interviewUpdate.updateComponents.components.filter((component) => component.component === "Question").map((component) => [component.kind, component.blocking]),
      [["choice", true], ["text", false]],
      "one open question per interview question",
    );

    assert.deepEqual(await core.report({ ticketId, state: "ready", text: "done", evidence: "ran it" }), {
      result: "accepted",
      stage: "completed",
    });
    await telemetry.waitEnded("pivot.ticket");
    const ended = await core.read({ kind: "ticket", ticketId });
    assert.equal(ended?.stage, "completed");
    assert.equal(ended?.outcome?.text, "done");
    assert.equal(ended?.outcome?.evidence, "ran it");
    assert.equal(ended?.latestReport?.state, "ready");

    assert.deepEqual(await core.report({ ticketId, state: "ready", text: "done", evidence: "ran it" }), { result: "ignored", stage: "completed" });
    assert.deepEqual(await core.report({ ticketId, state: "progress", text: "late" }), { result: "ignored", stage: "completed" });
    assert.deepEqual(await core.read({ kind: "open-tickets" }), []);
    await withTimeout(main.whenCalls(6), "the ready Report's relay");
    assert.equal(main.calls.length, 6, "ignored Reports were not relayed");
  });
});

test("the first terminal Report is final even before the period settles", { timeout: 30_000 }, async () => {
  const seal = holdAt("settle.before-seal");
  const main = scripted(() => say("ok"));
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), telemetry, testHooks: hooksOf(seal) }, async (pivot) => {
    const { core, messenger, probe } = pivot;
    const trigger = await messenger.emit({ text: "quiet", addressed: false });
    const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "work" });
    await whenAssigned(pivot, telemetry, ticketId);
    const first = { ticketId, state: "ready", text: "first result", evidence: "first check" } as const;

    try {
      assert.deepEqual(await core.report(first), { result: "accepted", stage: "completed" });
      await withTimeout(seal.reached, "the period to reach settle.before-seal");
      assert.deepEqual(await core.report(first), { result: "ignored", stage: "completed" });
      assert.equal(
        (await core.report({ ...first, text: "replacement result" })).result,
        "ignored",
        "a different ready Report must not be accepted before settle",
      );
      assert.equal((await core.report({ ...first, state: "dropped" })).result, "ignored");
    } finally {
      seal.release();
    }

    await telemetry.waitEnded("pivot.ticket");
    const ended = await core.read({ kind: "ticket", ticketId });
    assert.equal(ended?.stage, "completed");
    assert.equal(ended?.outcome?.text, first.text);
    assert.equal(ended?.outcome?.evidence, first.evidence);
    await withTimeout(main.whenCalls(1), "the first result's relay");
    await probe.mainIdle();
    assert.deepEqual(main.calls.map((last) => parseReport(last.text)?.body), [first.text]);
  });
});

test("a sizeable legacy Report is accepted and stored as plain text when no surface fits", { timeout: 30_000 }, async () => {
  const main = scripted(() => say("ok"));
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async (pivot) => {
    const { core, messenger } = pivot;
    const trigger = await messenger.emit({ text: "quiet", addressed: false });
    const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "work" });
    await whenAssigned(pivot, telemetry, ticketId);
    // The Report contract never capped text and evidence; a surface that cannot fit them is left off, not a refusal.
    const evidence = "x".repeat(70_000);
    assert.deepEqual(await core.report({ ticketId, state: "ready", text: "done", evidence }), { result: "accepted", stage: "completed" });
    await withTimeout(main.whenCalls(1), "the relayed Report");
    await telemetry.waitEnded("pivot.ticket");
    const entry = (await core.entries({ conversation: "main", limit: 20 })).items.find((item) => item.kind === "report");
    assert.equal(entry?.report?.text, "done");
    assert.equal(entry?.report?.evidence, evidence);
    assert.equal(entry?.report?.surface, undefined, "no surface was stored");
    assert.equal(entry?.report?.surfaceUnreadable, undefined, "an optional surface over a cap is not an error");
    const ended = await core.read({ kind: "ticket", ticketId });
    assert.equal(ended?.stage, "completed");
    assert.equal(ended?.outcome?.evidence, evidence);
  });
});

test("a Report with explicit parts is refused when its surface cannot fit, then accepted after the fix", { timeout: 30_000 }, async () => {
  const main = scripted(() => say("ok"));
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async (pivot) => {
    const { core, messenger } = pivot;
    const trigger = await messenger.emit({ text: "quiet", addressed: false });
    const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "work" });
    await whenAssigned(pivot, telemetry, ticketId);
    const parts = { how: "Rebuilt the wrapper." } as const;
    // The parts are the Executor's explicit input and the stored surface is their only drawing; an over-cap surface
    // must come back as a size refusal, not as a completed Report whose parts silently disappeared.
    await assert.rejects(
      core.report({ ticketId, state: "progress", text: "done", question: "Which?", evidence: "x".repeat(70_000), parts }),
      (error: unknown) => error instanceof CoreError && error.code === "invalid_input" && /do not fit a stored surface/.test(error.message),
    );
    const refused = await core.read({ kind: "ticket", ticketId });
    assert.equal(refused?.latestReport, undefined, "the refused Report stored nothing");
    assert.deepEqual(refused?.questions, [], "the refusal happened before any question opened");
    assert.equal(main.calls.length, 0, "the refused Report was not relayed");

    assert.deepEqual(await core.report({ ticketId, state: "ready", text: "done", evidence: "ran it", parts }), { result: "accepted", stage: "completed" });
    await withTimeout(main.whenCalls(1), "the corrected Report");
    await telemetry.waitEnded("pivot.ticket");
    const entry = (await core.entries({ conversation: "main", limit: 20 })).items.find((item) => item.kind === "report");
    assert.equal(entry?.report?.surface?.messages.length, 3, "the corrected Report keeps its parts as a surface");
    const data = entry?.report?.surface?.messages.find((message) => "updateDataModel" in message);
    assert.ok(data !== undefined && "updateDataModel" in data);
    const value = data.updateDataModel.value as Record<string, Record<string, unknown>>;
    assert.equal(value.content?.how, "Rebuilt the wrapper.");
  });
});

test("a Report may carry an ordered body of sections, and never parts as well", { timeout: 30_000 }, async () => {
  const main = scripted(() => say("ok"));
  const telemetry = observedTelemetry();
  // Each Report is past the progress interval: this test is about the body, not about the heartbeat rate.
  let now = Date.now();
  await withPivot({ main, executor: createFakeExecutor(), telemetry, now: () => (now += 180_000) }, async (pivot) => {
    const { core, messenger } = pivot;
    const trigger = await messenger.emit({ text: "body work", addressed: false });
    const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "body work" });
    await whenAssigned(pivot, telemetry, ticketId);
    const graph = { type: "pele", source: "flowchart LR\nperson -->|asks| core" } as const;
    const body = [
      {
        title: "흐름",
        summary: "사람이 묻고 core가 답하는 흐름을 그림 두 개가 보여 줍니다.",
        visuals: [
          { kind: "markdown" as const, text: "The person asks the core." },
          { kind: "picture" as const, picture: graph },
          { kind: "picture" as const, picture: { type: "code" as const, lines: ["$ pnpm test", "1 pass"] } },
        ],
      },
      { title: "설명", summary: "두 그림이 이 차례대로 본문에 놓였다는 것을 적었습니다.", visuals: [{ kind: "markdown" as const, text: "Both pictures are body, in this order." }] },
    ] as const;
    for (const extra of [{ parts: { how: "x" } }, { picture: graph }]) {
      await assert.rejects(
        core.report({ ticketId, state: "progress", text: "both", body, ...extra }),
        (error: unknown) => error instanceof CoreError && error.code === "invalid_input" && /body or parts/.test(error.message),
        "one Report says its body once",
      );
    }
    assert.partialDeepStrictEqual(await core.report({ ticketId, state: "progress", text: "with a body", body }), { result: "accepted", stage: "open" });
    assert.partialDeepStrictEqual(await core.report({ ticketId, state: "progress", text: "with a body", body }), { result: "ignored", stage: "open", identical: true }, "a repeat with the same body changes nothing");
    for (const blocks of [
      [],
      [{ kind: "markdown", text: "" }],
      [{ title: "확인한 것", summary: "" }],
      [{ title: "확인한 것", summary: "그림 하나가 무엇을 보여 주는지 정리했습니다.", visuals: [{ kind: "changed", lines: [], files: [] }] }],
      [{ title: "확인한 것", summary: "그림 하나가 무엇을 보여 주는지 정리했습니다.", visuals: [{ kind: "summary", text: "not a block kind" }] }],
      Array.from({ length: 13 }, (_, at) => ({ title: `섹션 ${at}`, summary: "그림 하나가 무엇을 보여 주는지 정리했습니다." })),
      [{ title: "확인한 것", summary: "그림 하나가 무엇을 보여 주는지 정리했습니다.", visuals: [{ kind: "next", question: "q", options: [{ key: "a", label: "A", result: "a", preview: graph }] }] }],
    ]) {
      await assert.rejects(
        core.report({ ticketId, state: "progress", text: "bad body", body: blocks } as never),
        (error: unknown) => error instanceof CoreError && error.code === "invalid_input",
        `a body of ${JSON.stringify(blocks).slice(0, 40)} is refused`,
      );
    }
    await assert.rejects(
      core.report({ ticketId, state: "progress", text: "old columns", body: [{ title: "그림", summary: "그림 하나가 무엇을 보여 주는지 정리했습니다.", visuals: [{ kind: "picture", picture: { type: "structure", columns: [["api"], ["db"]] } }] }] } as never),
      (error: unknown) => error instanceof CoreError && error.code === "invalid_input" && /pele/.test(error.message),
      "a new Report sends a graph, and is told so when it sends the old columns",
    );
    const entry = (await core.entries({ conversation: "main", limit: 20 })).items.find((item) => item.kind === "report" && item.report?.text === "with a body");
    const messages = entry?.report?.surface?.messages;
    assert.equal(messages?.length, 3, "the body lowered into one A2UI surface");
    const update = messages?.find((message) => "updateComponents" in message);
    assert.ok(update !== undefined && "updateComponents" in update);
    assert.deepEqual(
      update.updateComponents.components.map((component) => component.component),
      ["Report", "Lead", "Prose", "Picture", "Picture", "Section", "Prose", "Section"],
      "every visual of each section in the order the Executor wrote them",
    );
    assert.deepEqual(update.updateComponents.components[0]?.children, ["lead", "section-0", "section-1"]);
    await withTimeout(main.whenCalls(1), "the one relayed body Report");
    assert.equal(main.calls.length, 1, "the refused Reports were never relayed");
    assert.match(main.calls[0]!.text, /## 흐름[\s\S]*The person asks the core\.[\s\S]*person -->\|asks\| core[\s\S]*1 pass[\s\S]*## 설명[\s\S]*Both pictures are body, in this order\./);
  });
});
