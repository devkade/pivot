import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { entryId } from "@pivot/extension-api";
import { lifecycleLine } from "../src/lifecycle-log.ts";
import { ASK, CHATTER, populate, RESULT } from "./person-kit.ts";

const dir = await mkdtemp(join(tmpdir(), "pivot-lifecycle-"));
after(() => rm(dir, { recursive: true, force: true }));

test("lifecycle lines: a real host run logs each step with ids only", { timeout: 60_000 }, async () => {
  const { log, completed, chatter, startSent, startPending } = await populate(join(dir, "pivot.sqlite"));
  const lines = log.lines;

  const inOrder = [
    /^pivot: trigger received source=\S+ trigger=\S+ addressed=yes$/,
    /^pivot: disposition source=\S+ trigger=\S+ main-session candidates=none$/,
    new RegExp(`^pivot: disposition source=\\S+ trigger=\\S+ started tickets=${completed}$`),
    new RegExp(`^pivot: ticket opened ticket=${completed} thread=\\S+$`),
    new RegExp(`^pivot: receipt sent message=${startSent} thread=\\S+ attempts=1$`),
    new RegExp(`^pivot: ticket finished ticket=${completed} outcome=completed$`),
  ];
  let from = 0;
  for (const pattern of inOrder) {
    const at = lines.findIndex((line, index) => index >= from && pattern.test(line));
    assert.notEqual(at, -1, `a line matching ${pattern} after line ${from}\n${lines.join("\n")}`);
    from = at + 1;
  }

  assert.ok(
    lines.some((line) => new RegExp(`^pivot: receipt failed message=${startPending} thread=\\S+ attempts=1 error=.+$`).test(line)),
    "the failed start line is logged with the messenger's reason",
  );
  assert.ok(lines.some((line) => new RegExp(`^pivot: disposition source=\\S+ trigger=${chatter} filtered$`).test(line)), "the unaddressed message is logged as filtered");
  assert.ok(lines.every((line) => line.startsWith("pivot: ")));
  for (const text of [ASK, RESULT, CHATTER]) assert.ok(!lines.some((line) => line.includes(text)), "no message text in any line");
});

test("lifecycle lines: every event kind has a one-line format", () => {
  const source = { entry: entryId("chat") };
  const lines = [
    lifecycleLine({ kind: "trigger-received", source, triggerId: "t1", addressed: false, duplicate: true }),
    lifecycleLine({ kind: "disposition", source, triggerId: "t1", outcome: "delivered", ticketIds: ["k1"] }),
    lifecycleLine({ kind: "disposition", source, triggerId: "t1", outcome: "resumed", ticketIds: ["k1"] }),
    lifecycleLine({ kind: "receipt", messageId: "m1", threadKey: "chat:1" as never, result: "gone", attempts: 3 }),
    lifecycleLine({ kind: "receipt", messageId: "m2", threadKey: "chat:1" as never, result: "failed", attempts: 2, error: "Invalid Form Body:\nMust be 2000 or fewer in length" }),
    lifecycleLine({ kind: "receipt", messageId: "m2", threadKey: "chat:1" as never, result: "failed", attempts: 8, error: "Invalid Form Body", final: true }),
    lifecycleLine({ kind: "ticket-finished", ticketId: "k1", outcome: "stopped" }),
    lifecycleLine({ kind: "main-loop-steered", tools: ["read_tickets"], rounds: 3 }),
    lifecycleLine({ kind: "main-loop-stopped", tools: ["read_tickets", "read_health"], rounds: 3 }),
    lifecycleLine({ kind: "reply-nudged", threadKeys: ["chat:1"] }),
    lifecycleLine({ kind: "answer-not-sent", threadKeys: ["chat:1", "chat:2"] }),
    lifecycleLine({ kind: "ticket-unanswered", ticketId: "k1", threadKey: "chat:1" as never }),
    lifecycleLine({ kind: "compaction", conversation: "main", requestId: "r1", state: "requested", tokensBefore: 823000 }),
    lifecycleLine({ kind: "compaction", conversation: "k1", requestId: "r2", state: "compacted", tokensBefore: 90000, tokensAfter: 21000 }),
    lifecycleLine({ kind: "provider-limited", provider: "anthropic", reason: "rate-limited", nextTryAt: 1000 }),
    lifecycleLine({ kind: "provider-failed", provider: "anthropic", reason: "organization" }),
    lifecycleLine({ kind: "provider-recovered", provider: "anthropic" }),
  ];
  assert.deepEqual(lines, [
    "pivot: trigger received source=chat trigger=t1 addressed=no duplicate",
    "pivot: disposition source=chat trigger=t1 delivered tickets=k1",
    "pivot: disposition source=chat trigger=t1 resumed tickets=k1",
    "pivot: receipt gone message=m1 thread=chat:1 attempts=3",
    "pivot: receipt failed message=m2 thread=chat:1 attempts=2 error=Invalid Form Body: Must be 2000 or fewer in length",
    "pivot: receipt failed message=m2 thread=chat:1 attempts=8 error=Invalid Form Body final",
    "pivot: ticket finished ticket=k1 outcome=stopped",
    "pivot: main loop steered tools=read_tickets rounds=3",
    "pivot: main loop stopped tools=read_tickets,read_health rounds=3",
    "pivot: reply nudged threads=chat:1",
    "pivot: answer not sent threads=chat:1,chat:2",
    "pivot: ticket unanswered ticket=k1 thread=chat:1",
    "pivot: compaction requested conversation=main request=r1 tokens=823000",
    "pivot: compaction compacted conversation=k1 request=r2 tokens=90000->21000",
    "pivot: provider limited provider=anthropic reason=rate-limited next=1970-01-01T00:00:01.000Z",
    "pivot: provider failed provider=anthropic reason=organization",
    "pivot: provider recovered provider=anthropic",
  ]);
});
