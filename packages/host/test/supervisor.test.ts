import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyChange, createSupervisor, SETTLE_MS, type ChildProcess, type SupervisorDeps } from "../src/supervisor.ts";
import type { ChildMessage, SupervisorMessage } from "../src/supervisor-protocol.ts";

interface FakeChild extends ChildProcess {
  readonly id: number;
  readonly sent: SupervisorMessage[];
  readonly signals: NodeJS.Signals[];
  emit(message: ChildMessage): void;
  exit(code: number | null, signal?: NodeJS.Signals | null): void;
}

function harness(options: { gate?: boolean; paused?: boolean; reloadAnswer?: "reloaded" | "restart" | "failed" | "none" } = {}) {
  const children: FakeChild[] = [];
  const lines: string[] = [];
  const timers: { ms: number; resolve: () => void }[] = [];
  let gates = 0;
  const state = { gate: options.gate ?? true, paused: options.paused ?? false, reloadAnswer: options.reloadAnswer ?? "reloaded" };
  const deps: SupervisorDeps = {
    spawn() {
      let listener: ((message: ChildMessage) => void) | undefined;
      let resolveExit!: (exit: { code: number | null; signal: NodeJS.Signals | null }) => void;
      const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => (resolveExit = resolve));
      const child: FakeChild = {
        id: children.length + 1,
        sent: [],
        signals: [],
        exited,
        send(message) {
          child.sent.push(message);
          if (state.reloadAnswer !== "none") queueMicrotask(() => listener?.({ type: "reload-result", id: message.id, outcome: state.reloadAnswer as "reloaded" | "restart" | "failed" }));
        },
        kill(signal) {
          child.signals.push(signal);
          if (signal === "SIGTERM" || signal === "SIGKILL") resolveExit({ code: 0, signal: null });
        },
        onMessage(next) {
          listener = next;
        },
        emit: (message) => listener?.(message),
        exit: (code, signal = null) => resolveExit({ code, signal }),
      };
      children.push(child);
      return child;
    },
    async gate() {
      gates++;
      return state.gate ? { ok: true, output: "" } : { ok: false, output: "src/x.ts(1,1): error TS1005" };
    },
    paused: () => state.paused,
    delay(ms) {
      if (ms === SETTLE_MS) return Promise.resolve();
      return new Promise<void>((resolve) => timers.push({ ms, resolve }));
    },
    log: (line) => void lines.push(line),
    logError: (line) => void lines.push(`ERR ${line}`),
  };
  const supervisor = createSupervisor(deps);
  // Fires the pending delays of `ms` (the crash restart waits), as if that much time passed.
  const fire = (ms: number): void => {
    for (const timer of timers.splice(0).filter((t) => (t.ms === ms ? (t.resolve(), false) : true))) timers.push(timer);
  };
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  return { supervisor, children, lines, state, fire, flush, gates: () => gates };
}

test("classifyChange: extension code reloads, the rest of what the host runs swaps, everything else is ignored", () => {
  const cases: Record<string, "extension" | "core" | undefined> = {
    "extensions/messenger/src/rest.ts": "extension",
    "extensions/watchdog/instructions/notice.md": "extension",
    "extensions/messenger/package.json": "core",
    "extensions/messenger/test/rest.test.ts": undefined,
    "packages/core/src/runtime.ts": "core",
    "packages/core/instructions/main.md": "core",
    "packages/host/src/main.ts": "core",
    "packages/extension-api/src/extension.ts": "core",
    "packages/console/src/main.ts": undefined,
    "packages/e2e/src/world.ts": undefined,
    "packages/core/test/kit.ts": undefined,
    // The reload area moved with the directory: a leftover plugins/ path in a stale checkout is nothing the host runs.
    "plugins/messenger/src/rest.ts": undefined,
    "package-lock.json": "core",
    "package.json": "core",
    "README.md": undefined,
    "docs/environments.md": undefined,
    ".scratch/x/spec.md": undefined,
    ".git/index": undefined,
    "node_modules/@pivot/core/src/runtime.ts": undefined,
    "packages/core/src/.runtime.ts.swp": undefined,
    "packages/core/src/runtime.ts~": undefined,
    "packages/core/src/4913": undefined,
  };
  for (const [path, kind] of Object.entries(cases)) assert.equal(classifyChange(path), kind, path);
});

test("an extension change passes the gate and reloads inside the running process; no swap", async () => {
  const h = harness();
  h.supervisor.start();
  h.children[0]!.emit({ type: "ready" });
  h.supervisor.changed("extensions/messenger/src/rest.ts");
  h.supervisor.changed("extensions/messenger/src/transport.ts");
  await h.supervisor.idle();
  assert.equal(h.children.length, 1);
  assert.deepEqual(h.children[0]!.sent, [{ type: "reload-extensions", id: 1 }], "one reload for a burst of saves");
  assert.equal(h.gates(), 1);
  assert.ok(h.lines.some((line) => line.includes("extensions reloaded in process 1")));
});

test("a core change swaps the process: the old one is told to close before the new one starts", async () => {
  const h = harness();
  h.supervisor.start();
  h.children[0]!.emit({ type: "ready" });
  h.supervisor.changed("packages/core/src/runtime.ts");
  h.supervisor.changed("extensions/messenger/src/rest.ts");
  await h.supervisor.idle();
  assert.equal(h.children.length, 2);
  assert.deepEqual(h.children[0]!.signals, ["SIGTERM"]);
  assert.deepEqual(h.children[0]!.sent, [], "a swap reloads nothing in the old process");
});

test("a change that fails the gate leaves the running process alone and says why", async () => {
  const h = harness({ gate: false });
  h.supervisor.start();
  h.children[0]!.emit({ type: "ready" });
  h.supervisor.changed("packages/core/src/runtime.ts");
  h.supervisor.changed("extensions/messenger/src/rest.ts");
  await h.supervisor.idle();
  assert.equal(h.children.length, 1);
  assert.deepEqual(h.children[0]!.signals, []);
  assert.deepEqual(h.children[0]!.sent, []);
  assert.ok(h.lines.some((line) => line.startsWith("ERR") && line.includes("error TS1005")));
});

test("an extension reload the process answers with restart becomes a swap; a failed one keeps the process", async () => {
  const restart = harness({ reloadAnswer: "restart" });
  restart.supervisor.start();
  restart.children[0]!.emit({ type: "ready" });
  restart.supervisor.changed("extensions/messenger/src/rest.ts");
  await restart.supervisor.idle();
  assert.equal(restart.children.length, 2);

  const failed = harness({ reloadAnswer: "failed" });
  failed.supervisor.start();
  failed.children[0]!.emit({ type: "ready" });
  failed.supervisor.changed("extensions/messenger/src/rest.ts");
  await failed.supervisor.idle();
  assert.equal(failed.children.length, 1);
  assert.deepEqual(failed.children[0]!.signals, []);
});

test("while deploy holds the pause marker a change is not applied", async () => {
  const h = harness({ paused: true });
  h.supervisor.start();
  h.children[0]!.emit({ type: "ready" });
  h.supervisor.changed("packages/core/src/runtime.ts");
  await h.supervisor.idle();
  assert.equal(h.children.length, 1);
  assert.equal(h.gates(), 0);
});

test("a crashed process restarts after a delay; three starts that never open wait for a change, which starts it again", async () => {
  const h = harness();
  h.supervisor.start();
  h.children[0]!.emit({ type: "ready" });
  h.children[0]!.exit(1);
  await h.flush();
  assert.equal(h.children.length, 1, "nothing restarts before the delay");
  h.fire(1_000);
  await h.supervisor.idle();
  assert.equal(h.children.length, 2, "restarted after the first delay");

  h.children[1]!.exit(1);
  await h.flush();
  h.fire(2_000);
  await h.supervisor.idle();
  h.children[2]!.exit(1);
  await h.flush();
  h.fire(4_000);
  await h.supervisor.idle();
  h.children[3]!.exit(1);
  await h.flush();
  await h.supervisor.idle();
  assert.equal(h.children.length, 4);
  assert.ok(h.lines.some((line) => line.includes("3 starts in a row never opened, waiting for a change")));

  h.supervisor.changed("packages/core/src/runtime.ts");
  await h.supervisor.idle();
  assert.equal(h.children.length, 5, "a change that passes the gate starts it again");
});

test("a settings error (exit 78) waits for a change instead of restarting", async () => {
  const h = harness();
  h.supervisor.start();
  h.children[0]!.exit(78);
  await h.flush();
  h.fire(1_000);
  await h.supervisor.idle();
  assert.equal(h.children.length, 1);
  h.supervisor.changed("extensions/messenger/src/rest.ts");
  await h.supervisor.idle();
  assert.equal(h.children.length, 2, "with no process running, even an extension change starts one");
});

test("stop closes the process and nothing restarts after it", async () => {
  const h = harness();
  h.supervisor.start();
  h.children[0]!.emit({ type: "ready" });
  await h.supervisor.stop();
  assert.deepEqual(h.children[0]!.signals, ["SIGTERM"]);
  h.supervisor.changed("packages/core/src/runtime.ts");
  await h.flush();
  h.fire(1_000);
  await h.supervisor.idle();
  assert.equal(h.children.length, 1);
});
