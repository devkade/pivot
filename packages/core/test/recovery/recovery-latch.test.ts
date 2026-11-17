import assert from "node:assert/strict";
import { test } from "node:test";
import type { Storage } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { createFakeMessenger } from "@pivot/extension-api/testing";
import { ctx, deferred, observedTelemetry, startPivot } from "../kit.ts";
import {
  assertRecovered,
  execThatReports,
  fell,
  mainThatRelays,
  profileExecutor,
  shield,
  TEST_OPTIONS,
  type Crash,
} from "../recovery-kit.ts";

// Lets the commit that settles the latch through and rejects every commit after it: the Ticket stays "waiting" on a latch
// that is already terminal, which is the window section 6 point 1 of the S2 contract asks to prove.
function crashAfterLatchSettled(): Crash {
  const reached = deferred();
  let armed = false;
  return {
    hit: reached.promise,
    hooks: {},
    wrap(base: Storage): Storage {
      return new Proxy(shield(base), {
        get(target, property) {
          if (property === "commit") {
            return (batches: readonly (readonly { type: string; value?: { kind?: string; state?: { status?: string } } }[])[], receive: never, context: never) => {
              if (armed) throw new Error("storage lost (injected crash)");
              const settlesLatch = batches.flat().some((write) => write.type === "task" && write.value?.kind === "pivot.latch" && write.value.state?.status === "terminal");
              const done = target.commit(batches as never, receive, context);
              if (settlesLatch) {
                armed = true;
                reached.resolve();
              }
              return done;
            };
          }
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      }) as Storage;
    },
  };
}

test("a Ticket waiting on a latch that settled before the crash wakes after the reopen and completes (contract section 6, point 1)", TEST_OPTIONS, async () => {
  const main = mainThatRelays();
  const exec = execThatReports();
  const { extension, conversations } = profileExecutor({ submit: true });
  const messenger = createFakeMessenger();
  const base = new MemoryStorage();
  const crash = crashAfterLatchSettled();

  const first = await startPivot({ main, exec, executor: extension, messenger, storage: crash.wrap(base) });
  void messenger.emit({ text: "please write hello.txt" }).catch(() => undefined);
  await fell(first, crash);

  const tasks = async (kind: string) => (await base.scanTasks({ kind }, 10, undefined, ctx)).items;
  assert.equal((await tasks("pivot.latch"))[0]?.state.status, "terminal", "the latch settled before the crash");
  assert.equal((await tasks("pivot.ticket"))[0]?.state.status, "waiting", "and the Ticket was still parked on it");

  const telemetry = observedTelemetry();
  const platform = messenger.restart();
  const second = await startPivot({ main, exec, executor: extension, messenger: platform, storage: shield(base), telemetry });
  try {
    await assertRecovered({
      pivot: second,
      messenger: platform,
      telemetry,
      storage: base,
      conversations,
      main,
      exec,
      reopen: () => Promise.reject(new Error("not used")),
    });
  } finally {
    await second.stop();
  }
});
