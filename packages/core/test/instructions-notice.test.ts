import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { instructionsUpdatedText } from "../src/messages.ts";
import { call, consoleTrigger, parseTrigger, PLAIN_REPORT, quiesce, say, scripted, withPivot, workDirEnv } from "./kit.ts";
import type { Last, Scripted } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };
const NOTICE = instructionsUpdatedText();

interface Recorder {
  readonly model: Scripted;
  // The messages of each request this model was asked, in order: what the hook left for the provider.
  readonly requests: Message[][];
}

// A scripted model that also keeps each request's whole message list, system messages included, which `Scripted` drops.
function recording(router: (last: Last, index: number) => AssistantMessage): Recorder {
  const base = scripted(router);
  const requests: Message[][] = [];
  return {
    requests,
    model: {
      ...base,
      factory: (context, ...rest) => {
        requests.push([...context.messages]);
        return base.factory(context, ...rest);
      },
    },
  };
}


// Where each notice sits in one request (the user message it was appended to), and the message right after it.
const textAll = (message: Message): string =>
  typeof message.content === "string" ? message.content : (message.content as { type: string; text?: string }[]).map((p) => p.text ?? "").join("");
function noticesIn(messages: Message[]): { index: number; after: Message | undefined }[] {
  return messages.flatMap((message, index) => (message.role === "user" && textAll(message).includes(`[pivot] ${NOTICE}\n\n# Instance context\n\n## Main role\nend every answer with MANGO`) ? [{ index, after: messages[index + 1] }] : []));
}

const instructionsOf = (message: Message | undefined): string | null | undefined =>
  message?.role === "system" ? message.sections?.instructions : undefined;

function mainScript(): (last: Last) => AssistantMessage {
  return (last) => {
    if (last.role === "toolResult") return say("started");
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: "write hello.txt containing hi" });
    const report = PLAIN_REPORT.exec(last.text);
    if (report) return say(`The result: ${report[2]}`);
    return say("ok");
  };
}

const execScript = (_last: Last, index: number): AssistantMessage =>
  index === 0 ? call("report", { state: "ready", text: "done", evidence: "cat hello.txt printed hi" }) : say("finished");

async function inTempDir(body: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "pivot-instructions-notice-"));
  try {
    await body(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("Main's requests carry the notice right after an instructions update, on every request after it, and never before one", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const main = recording(mainScript());
    const exec = recording(execScript);
    await withPivot(
      {
        main: main.model,
        exec: exec.model,
        builtin: { workRoot: join(dir, "work"), agentHome: join(dir, "home") },
        env: workDirEnv,
        messengerless: true,
        mainPromptSuffix: "# Instance context\n\n## Main role\nend every answer with PINEAPPLE",
      },
      async (pivot) => {
        await pivot.core.receive(consoleTrigger("m1", "first job"));
        await quiesce(pivot);
        const beforeReload = main.requests.length;
        assert.ok(beforeReload > 0, "Main was asked at least once");
        for (const messages of main.requests) assert.deepEqual(noticesIn(messages), [], "no notice before any instructions update");

        await pivot.pivot.reconfigure({ mainPromptSuffix: "# Instance context\n\n## Main role\nend every answer with MANGO" });
        await pivot.core.receive(consoleTrigger("m2", "second job"));
        await quiesce(pivot);

        const after = main.requests.slice(beforeReload);
        assert.ok(after.length >= 2, `Main was asked again after the reload (${after.length} requests)`);
        for (const messages of after) {
          const notices = noticesIn(messages);
          assert.equal(notices.length, 1, "exactly one notice");
          const update = notices[0]!.after;
          assert.match(String(instructionsOf(update)), /MANGO/, "the notice follows the message that carries the new instructions");
        }

        assert.ok(exec.requests.length > 0, "the Executor was asked at least once");
        for (const messages of exec.requests) assert.deepEqual(noticesIn(messages), [], "an Executor never reads the notice");
      },
    );
  });
});
