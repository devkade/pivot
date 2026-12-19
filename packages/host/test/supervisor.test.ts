import assert from "node:assert/strict";
import { test } from "node:test";
import { type ChildProcess, STOP_GRACE_MS } from "../src/supervisor-child.ts";
import { classifyChange, createSupervisor, RELOAD_WAIT_MS, SETTLE_MS, type ProxyControl, type Supervisor, type SupervisorDeps } from "../src/supervisor.ts";
import type { Stall } from "../src/proxy.ts";
import { type ChildMessage, processStartOf, type ProcessStart, type SupervisorMessage } from "../src/supervisor-protocol.ts";

interface FakeChild extends ChildProcess {
  readonly id: number;
  readonly sent: SupervisorMessage[];
  readonly signals: NodeJS.Signals[];
  emit(message: ChildMessage): void;
  // Says what the real main.ts says: everything but the database is done, then the database is open.
  prepare(listenPort: number | null): void;
  open(listenPort: number | null): void;
  exit(code: number | null, signal?: NodeJS.Signals | null): void;
}

function harness(
  options: {
    gate?: boolean;
    fileVersion?: (path: string) => string | undefined;
    lostSpares?: number;
    applied?: SupervisorDeps["applied"];
    target?: () => string;
    handover?: SupervisorDeps["handover"];
    installOwed?: () => Promise<boolean>;
    paused?: boolean;
    reloadAnswer?: "reloaded" | "restart" | "failed" | "none";
    gateWait?: Promise<void>;
    publish?: () => Promise<void>;
    exitOnSignal?: boolean;
    release?: "released" | "none";
    drain?: "drain-failed" | "none";
    holdBudget?: number;
    restartOnlySettingsChanged?: () => readonly string[];
  } = {},
) {
  const children: FakeChild[] = [];
  const starts: ProcessStart[] = [];
  const lines: string[] = [];
  const timers: { ms: number; resolve: () => void }[] = [];
  const routed: string[] = [];
  let gates = 0;
  const pageBuilds: boolean[] = [];
  const state = {
    gate: options.gate ?? true,
    paused: options.paused ?? false,
    reloadAnswer: options.reloadAnswer ?? "reloaded",
    release: options.release ?? "released",
  };
  // The state machine owns no socket, so the proxy is a recorder here (proxy.ts has its own tests).
  const proxy: ProxyControl = {
    activate: (port) => void routed.push(`activate:${port}`),
    hold: () => void routed.push("hold"),
    stall: (why: Stall) => void routed.push(`stall:${why.kind}`),
  };
  const deps: SupervisorDeps = {
    proxy,
    ...(options.holdBudget === undefined ? {} : { holdBudgetMs: options.holdBudget }),
    ...(options.fileVersion && { fileVersion: options.fileVersion }),
    ...(options.handover && { handover: options.handover }),
    ...(options.restartOnlySettingsChanged === undefined ? {} : { restartOnlySettingsChanged: options.restartOnlySettingsChanged }),
    spawn(start) {
      starts.push(start);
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
          if (message.type === "drain" && options.drain !== "none") listener?.({ type: options.drain ?? "drained", id: message.id });
          if (message.type === "activate") listener?.({ type: "activated" });
          if (message.type === "release" && state.release === "released") {
            queueMicrotask(() => {
              listener?.({ type: "released" });
              resolveExit({ code: 0, signal: null });
            });
          }
          if (message.type !== "reload-extensions" || state.reloadAnswer === "none") return;
          queueMicrotask(() => listener?.({ type: "reload-result", id: message.id, outcome: state.reloadAnswer as "reloaded" | "restart" | "failed" }));
        },
        kill(signal) {
          child.signals.push(signal);
          if (options.exitOnSignal !== false && (signal === "SIGTERM" || signal === "SIGKILL")) resolveExit({ code: 0, signal: null });
        },
        onMessage(next) {
          listener = next;
        },
        emit: (message) => listener?.(message),
        prepare: (listenPort) => listener?.({ type: "prepared", listenPort }),
        open: (listenPort) => listener?.({ type: "ready", listenPort }),
        exit: (code, signal = null) => resolveExit({ code, signal }),
      };
      children.push(child);
      return child;
    },
    ...(options.applied && { applied: options.applied }),
    ...(options.installOwed ? { installOwed: options.installOwed } : {}),
    async gate(build = true) {
      pageBuilds.push(build);
      gates++;
      await options.gateWait;
      if (gates <= (options.lostSpares ?? 0)) return { ok: true, output: "", spawn() { throw new Error("lost standby"); } };
      return state.gate ? { ok: true, output: "", ...(options.target && { target: options.target() }), ...(options.handover && { api: [2, 3] as const }), ...(options.publish && { publish: options.publish }) } : { ok: false, output: "src/x.ts(1,1): error TS1005" };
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
    for (const timer of timers.splice(0)) {
      if (timer.ms === ms) timer.resolve();
      else timers.push(timer);
    }
  };
  // Lets the queued steps (the gate, a handshake answer) run without waiting for a delay nobody fired.
  const flush = async (): Promise<void> => {
    for (let turn = 0; turn < 4; turn++) await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { supervisor, children, starts, lines, routed, state, fire, flush, pageBuilds, gates: () => gates };
}

test("classifyChange: extension code reloads, the rest of what the host runs swaps, everything else is ignored", () => {
  const cases: Record<string, "extension" | "core" | undefined> = {
    "extensions/messenger/src/rest.ts": "extension",
    "extensions/watchdog/prompts/notice-action.md": "extension",
    "extensions/messenger/package.json": "core",
    "extensions/messenger/test/rest.test.ts": undefined,
    "packages/core/src/runtime.ts": "core",
    "packages/core/prompts/main.md": "core",
    "packages/host/src/main.ts": "core",
    "packages/extension-api/src/extension.ts": "core",
    "packages/e2e/src/world.ts": undefined,
    "packages/core/test/kit.ts": undefined,
    // The reload area moved with the directory: a leftover plugins/ path in a stale checkout is nothing the host runs.
    "plugins/messenger/src/rest.ts": undefined,
    "package.json": "core",
    "pnpm-lock.yaml": "core",
    "pnpm-workspace.yaml": "core",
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

test("Console changes share one gate with extension changes and never request a child for UI alone", async () => {
  const h = harness();
  h.supervisor.start();
  h.children[0]!.open(5001);
  h.supervisor.changed("packages/console/src/app.tsx");
  await h.flush();
  assert.equal(h.children.length, 1);
  assert.equal(h.children[0]!.sent.length, 0);
  h.supervisor.changed("packages/console/src/app.tsx");
  h.supervisor.changed("extensions/messenger/src/rest.ts");
  await h.supervisor.idle();
  assert.deepEqual(h.pageBuilds, [true, true]);
  assert.deepEqual(h.children[0]!.sent.map((message) => message.type), ["reload-extensions"]);
});

test("extension web edits publish in place and wait for server code in a mixed batch", async () => {
  const publications: string[][] = [];
  const h = harness({ publish: async () => { publications.push(h.children.flatMap(child => child.sent.map(msg => msg.type))); } });
  h.supervisor.start();
  h.children[0]!.open(5001);
  for (const answer of ["web", "failed", "reloaded"] as const) {
    h.supervisor.changed("extensions/sync/web/status.ts");
    if (answer !== "web") {
      h.state.reloadAnswer = answer;
      h.supervisor.changed("extensions/sync/src/index.ts");
    }
    await h.supervisor.idle();
  }
  assert.deepEqual(h.pageBuilds, [true, true, true]);
  assert.deepEqual(publications, [[], ["reload-extensions", "reload-extensions"]]);
  assert.equal(h.children.length, 1);
});

test("a page outside the running API waits for a compatible generation before publishing", async () => {
  const events: string[] = [];
  const h = harness({
    publish: async () => { events.push("publish"); },
    handover: {
      backup: "saved",
      async compatible(_port, generation, [min, max]) { return min <= generation && generation <= max; },
      async record(stage) { events.push(stage); },
      async probe() {},
    },
  });
  h.supervisor.start();
  h.children[0]!.open(5001);
  h.supervisor.changed("packages/console/index.html");
  await h.flush();
  assert.deepEqual(events, ["preparing"]);
  h.children[1]!.emit({ type: "prepared", generation: 2, version: "v2", listenPort: 5002 });
  await h.flush();
  assert.deepEqual(events, ["preparing", "draining", "releasing"], "no UI publication until the new server opens");
  h.children[1]!.open(5002);
  await h.supervisor.idle();
  assert.deepEqual(events, ["preparing", "draining", "releasing", "publish", "routing", "active"]);
  h.supervisor.changed("packages/console/index.html");
  await h.supervisor.idle();
  assert.deepEqual(events.slice(6), ["preparing", "publish", "active"]);
  assert.equal(h.children.length, 2);
});

test("a Host edit retries the Console page a previous candidate could not serve", async () => {
  const h = harness({
    handover: {
      backup: "saved",
      async compatible(_port, generation) { return generation === 3; },
      async record() {},
      async probe() {},
    },
  });
  h.supervisor.start();
  h.children[0]!.open(5001);
  h.supervisor.changed("packages/console/index.html");
  await h.flush();
  h.children[1]!.emit({ type: "prepared", generation: 2, version: "v2", listenPort: 5002 });
  await h.supervisor.idle();
  assert.deepEqual(h.pageBuilds, [true]);
  h.supervisor.changed("packages/host/src/main.ts");
  await h.flush();
  assert.deepEqual(h.pageBuilds, [true, true]);
  h.children[2]!.emit({ type: "prepared", generation: 3, version: "v3", listenPort: 5003 });
  await h.flush();
  h.children[2]!.open(5003);
  await h.supervisor.idle();
  assert.equal(h.routed.at(-1), "activate:5003");
});

test("a snapshot event for the same file cannot schedule another swap, but a new edit can", async () => {
  let version: string | undefined = "first";
  const h = harness({ fileVersion: () => version });
  h.supervisor.start();
  h.children[0]!.open(8001);
  const notify = async () => {
    h.supervisor.changed("packages/core/src/runtime.ts");
    await h.flush();
    const child = h.children.at(-1)!;
    child.prepare(8000 + child.id);
    await h.flush();
    child.open(8000 + child.id);
    await h.supervisor.idle();
  };
  await notify();
  await notify();
  assert.equal(h.gates(), 1);
  version = "second";
  await notify();
  version = undefined;
  await notify();
  version = "second";
  await notify();
  assert.equal(h.gates(), 4);
});

test("a late watch event for the already activated revision does not queue a second swap", async () => {
  const h = harness({ applied: async (paths) => paths.size === 1 && paths.has("packages/host/src/main.ts") });
  h.supervisor.start();
  h.children[0]!.open(5001);
  h.supervisor.changed("packages/host/src/main.ts");
  await h.supervisor.idle();
  assert.equal(h.gates(), 0);
  h.supervisor.changed("packages/host/src/main.ts");
  h.supervisor.changed("packages/core/src/api.ts");
  await h.flush();
  assert.equal(h.gates(), 1);
  assert.equal(h.children.length, 2);
  await h.supervisor.stop();
});

test("a local lock change holds the entire batch until the installed lock catches up", async () => {
  let owed = true;
  const h = harness({ installOwed: async () => owed });
  h.supervisor.start();
  h.children[0]!.open(5001);
  h.supervisor.changed("pnpm-lock.yaml");
  h.supervisor.changed("packages/console/src/app.tsx");
  await h.supervisor.idle();
  assert.equal(h.gates(), 0);
  assert.equal(h.children.length, 1);
  owed = false;
  h.supervisor.changed("node_modules/.pnpm/lock.yaml");
  await h.flush();
  assert.deepEqual(h.pageBuilds, [true]);
  h.children[1]!.prepare(5002);
  await h.flush();
  assert.deepEqual(h.children[1]!.sent, [{ type: "go" }]);
  h.children[1]!.open(5002);
  await h.supervisor.idle();
  assert.deepEqual(h.children[1]!.sent, [{ type: "go" }, { type: "activate" }]);
});

test("a change to the supervisor's own code logs that a supervisor restart applies it, once per batch; a core change elsewhere does not", async () => {
  const h = harness();
  h.supervisor.start();
  h.children[0]!.open(5001);
  h.supervisor.changed("packages/host/src/supervisor.ts");
  h.supervisor.changed("packages/host/src/proxy.ts");
  await h.flush();
  assert.equal(h.children.length, 1);
  assert.equal(h.gates(), 0);
  h.supervisor.requestSwap("settings");
  await h.supervisor.idle();
  assert.equal(h.children.length, 1);
  const ownCodeLines = h.lines.filter((line) => line.includes("its own code changed"));
  assert.equal(ownCodeLines.length, 1, "one line for the whole batch, not one per file");
  assert.ok(ownCodeLines[0]!.includes("launchctl kickstart -k"));
  assert.ok(ownCodeLines[0]!.includes("pnpm run start:dev"));

  const core = harness();
  core.supervisor.start();
  core.children[0]!.open(5001);
  core.supervisor.changed("packages/core/src/runtime.ts");
  await core.flush();
  core.children[1]!.prepare(5002);
  await core.flush();
  core.children[1]!.open(5002);
  await core.supervisor.idle();
  assert.ok(!core.lines.some((line) => line.includes("its own code changed")));
});

test("settings only the supervisor reads log a restart notice on a swap, exactly when they differ from what it started with", async () => {
  const changed = harness({ restartOnlySettingsChanged: () => ["server.port", "server.tailscale.enabled"] });
  changed.supervisor.start();
  changed.children[0]!.open(5001);
  changed.supervisor.changed("packages/core/src/runtime.ts");
  await changed.flush();
  assert.equal(changed.children.length, 1, "a child swap cannot apply boot settings");
  await changed.supervisor.idle();
  assert.ok(changed.lines.some((line) => line.includes("server.port, server.tailscale.enabled changed") && line.includes("only a supervisor restart applies them")));

  const unchanged = harness();
  unchanged.supervisor.start();
  unchanged.children[0]!.open(5001);
  unchanged.supervisor.changed("packages/core/src/runtime.ts");
  await unchanged.flush();
  unchanged.children[1]!.prepare(5002);
  await unchanged.flush();
  unchanged.children[1]!.open(5002);
  await unchanged.supervisor.idle();
  assert.ok(!unchanged.lines.some((line) => line.includes("only a supervisor restart applies")));
});

test("an extension change passes the gate and reloads inside the running process; no swap", async () => {
  const h = harness();
  h.supervisor.start();
  h.children[0]!.open(5001);
  h.supervisor.changed("extensions/messenger/src/rest.ts");
  h.supervisor.changed("extensions/messenger/src/transport.ts");
  await h.supervisor.idle();
  assert.equal(h.children.length, 1);
  assert.deepEqual(h.children[0]!.sent, [{ type: "reload-extensions", id: 1 }], "one reload for a burst of saves");
  assert.deepEqual(h.pageBuilds, [false]);
  assert.ok(h.lines.some((line) => line.includes("extensions reloaded in process 1")));
});

test("a core change prepares the next generation before the old one releases the database", async () => {
  const h = harness();
  h.supervisor.start();
  h.children[0]!.open(5101);
  h.supervisor.changed("packages/core/src/runtime.ts");
  h.supervisor.changed("extensions/messenger/src/rest.ts");
  await h.flush();
  assert.equal(h.children.length, 2, "the next generation starts while the old one still serves");
  assert.deepEqual(h.children[0]!.sent, [], "the old generation is not asked for anything until the next one prepared");
  assert.deepEqual(h.routed, ["hold", "activate:5101"], "the port still answers from the old generation");

  h.children[1]!.prepare(5102);
  await h.flush();
  assert.deepEqual(h.children[0]!.sent, [{ type: "drain", id: 2 }, { type: "release" }], "only now is the database asked for");
  assert.deepEqual(h.children[1]!.sent, [{ type: "go" }], "the next generation opens only after `released`");
  assert.deepEqual(h.routed, ["hold", "activate:5101", "hold"], "connections are held across the handover");
  assert.deepEqual(h.children[0]!.signals, [], "a generation that releases on its own is not signalled");

  h.children[1]!.open(5102);
  await h.supervisor.idle();
  assert.deepEqual(h.routed, ["hold", "activate:5101", "hold", "activate:5102"]);
  assert.ok(!h.routed.some((route) => route.startsWith("stall")), "an ordinary swap never stalls the port (its hold budget is not reached)");
});

test("no two generations hold the database: the next one is told to go only after the old one released it", async () => {
  const h = harness({ release: "none" });
  h.supervisor.start();
  h.children[0]!.open(5201);
  h.supervisor.changed("packages/core/src/runtime.ts");
  await h.flush();
  h.children[1]!.prepare(5202);
  await h.flush();
  assert.deepEqual(h.children[0]!.sent, [{ type: "drain", id: 2 }, { type: "release" }]);
  assert.deepEqual(h.children[1]!.sent, [], "nothing opens the database while the old generation still holds it");

  h.fire(25_000);
  await h.flush();
  assert.deepEqual(h.children[0]!.signals, [], "a deadline never forces a swap");
  assert.deepEqual(h.children[1]!.sent, []);
  assert.equal(h.routed.at(-1), "stall:failed");
  assert.ok(h.lines.some((line) => line.includes("did not release the database")));
});

for (const lostSpares of [1, 3]) test(`losing ${lostSpares} checked standbys never releases the owner before a fresh check`, async () => {
  const stages: string[] = [];
  const h = harness({ lostSpares, handover: { backup: "saved", async record(stage) { stages.push(stage); }, async probe() {} } });
  h.supervisor.start();
  h.children[0]!.open(5201);
  h.supervisor.requestSwap("disk changed");
  await h.flush();
  assert.equal(h.gates(), Math.min(lostSpares + 1, 3));
  assert.equal(stages.filter((stage) => stage === "cancelled").length, lostSpares);
  assert.deepEqual(h.children[0]!.sent, []);
  if (lostSpares === 1) {
    h.children[1]!.emit({ type: "prepared", generation: 3, listenPort: 5203, version: "verified" });
    await h.flush();
    h.children[1]!.open(5203);
  }
  await h.supervisor.idle();
  assert.equal(stages.at(-1), lostSpares === 1 ? "active" : "cancelled");
  assert.equal(h.routed.at(-1), lostSpares === 1 ? "activate:5203" : "activate:5201");
});

test("a moving disk target is checked again without another restart request", async () => {
  let target = "first";
  const h = harness({ target: () => target });
  h.supervisor.start();
  h.children[0]!.open(5201);
  h.supervisor.requestSwap("disk changed");
  await h.flush();
  target = "latest";
  h.children[1]!.emit({ type: "prepared", listenPort: 5202, version: target });
  await h.flush();
  assert.equal(h.gates(), 2);
  assert.deepEqual(h.children[0]!.sent, []);
  h.children[2]!.emit({ type: "prepared", listenPort: 5203, version: target });
  await h.flush();
  h.children[2]!.open(5203);
  await h.supervisor.idle();
  assert.equal(h.routed.at(-1), "activate:5203");
});

test("drain retries are bounded and restore control to the requesting process", async () => {
  const h = harness({ target: () => "latest", drain: "drain-failed" });
  h.supervisor.start();
  const owner = h.children[0]!;
  owner.open(5201);
  owner.emit({ type: "swap-requested", reason: "the code on disk changed since this process started" });
  for (let index = 1; index <= 3; index++) {
    await h.flush();
    h.children[index]!.emit({ type: "prepared", listenPort: 5201 + index, version: "latest" });
  }
  await h.supervisor.idle();
  assert.equal(h.gates(), 3);
  assert.equal(owner.sent.filter((message) => message.type === "resume").length, 3);
  assert.equal(owner.sent.at(-1)?.type, "swap-failed");
  assert.ok(!owner.sent.some((message) => message.type === "release"));
});

for (const drain of ["drain-failed", "none"] as const) {
  test(`a failed or expired drain reopens admission without releasing the owner (${drain})`, async () => {
    const h = harness({ drain });
    h.supervisor.start();
    h.children[0]!.open(5201);
    h.supervisor.requestSwap("test");
    await h.flush();
    h.children[1]!.prepare(5202);
    await h.flush();
    assert.deepEqual(h.routed.slice(2), drain === "none" ? ["hold"] : ["hold", "activate:5201"], "stop routing before the old owner seals");
    h.fire(5_000);
    await h.supervisor.idle();
    assert.deepEqual(h.children[0]!.sent, [{ type: "drain", id: 2 }, { type: "resume", id: 2 }]);
    assert.deepEqual(h.children[1]!.sent, []);
    assert.deepEqual(h.routed.slice(2), ["hold", "activate:5201"], "resume routes the queued requests to the original owner");
  });
}

test("a cancelled handover keeps routing to the owner while the candidate exits past the hold deadline", async () => {
  const h = harness({ drain: "drain-failed", exitOnSignal: false, holdBudget: 1_500 });
  h.supervisor.start();
  h.children[0]!.open(5201);
  h.supervisor.requestSwap("test");
  await h.flush();
  const candidate = h.children[1]!;
  candidate.prepare(5202);
  await h.flush();
  assert.deepEqual(candidate.signals, ["SIGTERM"]);
  assert.deepEqual(h.children[0]!.sent, [{ type: "drain", id: 2 }, { type: "resume", id: 2 }]);
  assert.deepEqual(h.routed.slice(2), ["hold", "activate:5201"]);
  h.fire(1_500);
  await h.flush();
  assert.equal(h.routed.at(-1), "activate:5201");
  candidate.exit(0);
  await h.supervisor.idle();
  assert.deepEqual(h.routed.slice(2), ["hold", "activate:5201"]);
});

// #705: nothing bounded the port hold, so a handover that stalled kept clients queued for minutes. The budget cuts what
// can still be cut and answers the port itself while it cannot.
test("a hold that passes its budget before the database is released ends the swap, and the old generation keeps serving", async () => {
  const stages: string[] = [];
  const h = harness({
    drain: "none",
    holdBudget: 1_500,
    handover: { backup: "saved", async record(stage, _generation, _gate, failure) { stages.push(failure ? `${stage}: ${failure}` : stage); }, async probe() {} },
  });
  h.supervisor.start();
  const owner = h.children[0]!;
  owner.open(5201);
  h.supervisor.requestSwap("test");
  await h.flush();
  h.children[1]!.emit({ type: "prepared", generation: h.children[1]!.id, listenPort: 5202, version: "base" });
  await h.flush();
  assert.deepEqual(h.routed.slice(2), ["hold"], "the port stops admitting to a generation that is sealing");

  // The drain never answers: the budget is what ends the wait.
  h.fire(1_500);
  await h.supervisor.idle();
  assert.deepEqual(h.routed.slice(2), ["hold", "stall:handover", "activate:5201"], "the port answers the retryable 503, then the owner takes it back");
  assert.deepEqual(owner.sent, [{ type: "drain", id: 2 }, { type: "resume", id: 2 }], "admission reopens and the database is never released");
  assert.deepEqual(h.children[1]!.sent, [], "the candidate never reached the database");
  assert.ok(h.lines.some((line) => line.includes("hold budget")), "the log names the budget that ended it");
  assert.match(stages.at(-1) ?? "", /^cancelled: the database was not released within the 1500 ms hold budget$/);
  assert.equal(h.gates(), 1, "a budget overrun is not retried at once: it would stall the port again");

  // The generation that was serving still serves.
  owner.open(5201);
  await h.flush();
  assert.equal(h.routed.at(-1), "activate:5201");
});

test("a hold that passes its budget after the database is released answers the port and recovers the previous generation", async () => {
  const h = harness({ holdBudget: 1_500 });
  h.supervisor.start();
  h.children[0]!.open(5201);
  h.supervisor.requestSwap("test");
  await h.flush();
  h.children[1]!.prepare(5202);
  await h.flush();
  assert.deepEqual(h.children[1]!.sent, [{ type: "go" }], "the candidate was told to open after the release");
  assert.equal(h.routed.at(-1), "hold", "nothing serves while the candidate opens");

  // The candidate never opens. Past the budget the port answers rather than queueing, and the swap hands over to the
  // previous generation instead of waiting out the 60 s open bound.
  h.fire(1_500);
  await h.flush();
  assert.ok(h.routed.includes("stall:handover"), "held and new connections are answered the retryable 503");
  assert.equal(h.starts[2]?.reason, "recover previous generation");
  const recovery = h.children[2]!;
  recovery.prepare(5203);
  await h.flush();
  recovery.open(5203);
  await h.supervisor.idle();
  assert.equal(h.routed.at(-1), "activate:5203", "a generation serves again");
  assert.deepEqual(h.children[0]!.sent, [{ type: "drain", id: 2 }, { type: "release" }], "the old owner released once and was not asked again");
  assert.equal(h.children[1]!.signals.at(-1), "SIGTERM", "the candidate that never opened is stopped, not waited for");
  assert.deepEqual(recovery.sent, [{ type: "go" }, { type: "activate" }], "only the recovered generation opens the database");
});

test("an owner crash while draining restores the saved executable in standby, bypassing ordinary restart", async () => {
  const h = harness({ drain: "none" });
  h.supervisor.start();
  h.children[0]!.open(5201);
  h.supervisor.requestSwap("test");
  await h.flush();
  h.children[1]!.prepare(5202);
  await h.flush();
  assert.deepEqual(h.children[0]!.sent, [{ type: "drain", id: 2 }]);
  h.children[0]!.exit(1);
  await h.flush();
  assert.deepEqual(h.children[1]!.sent, []);
  assert.equal(h.starts[2]?.cause, "swap");
  assert.equal(h.starts[2]?.reason, "recover previous generation");
  const recovery = h.children[2]!;
  recovery.prepare(5203);
  await h.flush();
  assert.deepEqual(recovery.sent, [{ type: "go" }]);
  recovery.open(5203);
  await h.supervisor.idle();
  assert.deepEqual(recovery.sent, [{ type: "go" }, { type: "activate" }]);
  assert.equal(h.routed.at(-1), "activate:5203");
});

test("an exit without released recovers the previous generation and stops if recovery fails", async () => {
  const h = harness({ release: "none" });
  h.supervisor.start();
  h.children[0]!.open(5201);
  h.supervisor.requestSwap("test");
  await h.flush();
  h.children[1]!.prepare(5202);
  await h.flush();
  h.children[0]!.exit(1);
  await h.flush();
  assert.deepEqual(h.children[1]!.sent, []);
  assert.equal(h.starts[2]?.reason, "recover previous generation");
  h.children[2]!.exit(1);
  await h.supervisor.idle();
  assert.equal(h.routed.at(-1), "stall:failed");
  h.supervisor.changed("packages/core/src/runtime.ts");
  await h.supervisor.idle();
  assert.equal(h.children.length, 3);
});

test("a generation that cannot prepare leaves the old one serving and never moves the port", async () => {
  let published = 0;
  const h = harness({ publish: async () => { published++; } });
  h.supervisor.start();
  h.children[0]!.open(5301);
  h.supervisor.changed("packages/core/src/runtime.ts");
  await h.flush();
  assert.equal(h.children.length, 2);
  // What a compose error or a port already in use looks like from here: it exits before it says `prepared`.
  h.children[1]!.exit(1);
  await h.supervisor.idle();
  assert.deepEqual(h.children[0]!.sent, [], "the serving generation was never asked to release");
  assert.deepEqual(h.children[0]!.signals, []);
  assert.deepEqual(h.routed, ["hold", "activate:5301"], "the port never left the old generation");
  assert.equal(h.children.length, 2, "a failed preparation does not restart anything by itself");
  assert.equal(published, 0, "passing the gate never publishes a page");
  assert.ok(h.lines.some((line) => line.includes("never prepared") && line.includes("keeps serving")));

  h.supervisor.changed("packages/core/src/runtime.ts");
  await h.flush();
  h.children[2]!.prepare(5302);
  await h.flush();
  h.children[2]!.open(5302);
  await h.supervisor.idle();
  assert.deepEqual(h.routed.at(-1), "activate:5302", "a later change still swaps");
  assert.equal(published, 1);
});

test("a replacement that exits right after preparing leaves the old generation serving", async () => {
  const h = harness();
  h.supervisor.start();
  h.children[0]!.open(5301);
  h.supervisor.changed("packages/core/src/runtime.ts");
  await h.flush();
  const candidate = h.children[1]!;
  candidate.prepare(5302);
  candidate.exit(1);
  await h.supervisor.idle();

  assert.deepEqual(h.children[0]!.sent, [], "the old generation was never asked to release");
  assert.deepEqual(h.routed, ["hold", "activate:5301"]);
  assert.deepEqual(candidate.sent, []);
});

test("a replacement that exits during handover is not promoted and a fresh generation serves", async () => {
  const h = harness({ release: "none" });
  h.supervisor.start();
  const old = h.children[0]!;
  old.open(5301);
  h.supervisor.changed("packages/core/src/runtime.ts");
  await h.flush();
  const candidate = h.children[1]!;
  candidate.prepare(5302);
  await h.flush();
  assert.deepEqual(old.sent, [{ type: "drain", id: 2 }, { type: "release" }]);
  candidate.exit(1);
  await h.flush();
  assert.equal(h.children.length, 2, "recovery waits for database release");
  old.emit({ type: "released" });
  old.exit(0);
  await h.flush();

  assert.deepEqual(candidate.sent, [], "the exited child never receives go");
  assert.equal(h.children.length, 3);
  assert.equal(h.routed.at(-1), "hold", "requests wait until a live process opens");
  const recovery = h.children[2]!;
  recovery.prepare(5303);
  await h.flush();
  assert.deepEqual(recovery.sent, [{ type: "go" }]);
  recovery.open(5303);
  await h.supervisor.idle();
  assert.equal(h.routed.at(-1), "activate:5303");
});

test("a generation that binds nothing makes the port answer the disabled 503", async () => {
  const h = harness();
  h.supervisor.start();
  h.children[0]!.open(null);
  await h.flush();
  assert.deepEqual(h.routed, ["hold", "stall:disabled"]);
});

test("the first start and a crash restart go straight through prepare, and the port holds meanwhile", async () => {
  const h = harness();
  h.supervisor.start();
  h.children[0]!.prepare(5401);
  await h.flush();
  assert.deepEqual(h.children[0]!.sent, [{ type: "go" }], "with nothing to overlap, the database opens at once");
  h.children[0]!.open(5401);
  h.children[0]!.exit(1);
  await h.flush();
  assert.deepEqual(h.routed, ["hold", "activate:5401", "hold"], "the hold queue rides through the restart delay");
  h.fire(1_000);
  await h.supervisor.idle();
  h.children[1]!.prepare(5402);
  await h.flush();
  h.children[1]!.open(5402);
  await h.flush();
  assert.deepEqual(h.routed.at(-1), "activate:5402");
});

test("three starts that never open stall the port with what the supervisor logged", async () => {
  const h = harness();
  h.supervisor.start();
  for (let boot = 0; boot < 3; boot++) {
    h.children[boot]!.exit(1);
    await h.flush();
    // A start that never opened counts before the delay is chosen, so the first wait here is already the second step.
    h.fire([2_000, 4_000, 4_000][boot]!);
    await h.supervisor.idle();
  }
  assert.deepEqual(h.routed.at(-1), "stall:failed");
  assert.ok(h.lines.some((line) => line.includes("3 starts in a row never opened")));
});

test("a change that fails the gate leaves the running process alone and says why", async () => {
  const h = harness({ gate: false });
  h.supervisor.start();
  h.children[0]!.open(5001);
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
  restart.children[0]!.open(5001);
  restart.supervisor.changed("extensions/messenger/src/rest.ts");
  await restart.flush();
  assert.equal(restart.children.length, 2);

  const failed = harness({ reloadAnswer: "failed" });
  failed.supervisor.start();
  failed.children[0]!.open(5001);
  failed.supervisor.changed("extensions/messenger/src/rest.ts");
  await failed.supervisor.idle();
  assert.equal(failed.children.length, 1);
  assert.deepEqual(failed.children[0]!.signals, []);
});

test("while deploy holds the pause marker a change is not applied", async () => {
  const h = harness({ paused: true });
  h.supervisor.start();
  h.children[0]!.open(5001);
  h.supervisor.changed("packages/core/src/runtime.ts");
  await h.supervisor.idle();
  assert.equal(h.children.length, 1);
  assert.equal(h.gates(), 0);
});

for (const [name, change] of [
  ["extension reload", (supervisor: Supervisor) => supervisor.changed("extensions/messenger/src/rest.ts")],
  ["core swap", (supervisor: Supervisor) => supervisor.changed("packages/core/src/runtime.ts")],
  ["requested swap", (supervisor: Supervisor) => supervisor.requestSwap("settings changed")],
] as const) {
  test(`deploy pause during the gate prevents ${name}`, async () => {
    const gate = Promise.withResolvers<void>();
    const h = harness({ gateWait: gate.promise });
    h.supervisor.start();
    const old = h.children[0]!;
    old.open(5001);
    change(h.supervisor);
    await h.flush();
    assert.equal(h.gates(), 1);
    h.state.paused = true;
    gate.resolve();
    await h.flush();

    assert.deepEqual(old.sent, [], "no reload reaches the running child");
    assert.equal(h.children.length, 1, "no swap child is started");
    assert.deepEqual(h.routed, ["hold", "activate:5001"]);
  });
}

test("a slow reload can still finish without replacing its owner", async () => {
  const h = harness({ reloadAnswer: "none" });
  h.supervisor.start();
  const old = h.children[0]!;
  old.open(5001);
  h.supervisor.changed("extensions/messenger/src/rest.ts");
  await h.flush();
  h.fire(RELOAD_WAIT_MS);
  await h.flush();
  assert.equal(h.children.length, 1);
  old.emit({ type: "reload-result", id: 1, outcome: "reloaded" });
  await h.supervisor.idle();
  assert.ok(h.lines.some((line) => line.includes("extensions reloaded in process 1")));
});

test("deploy pause during a reload prevents its fallback swap", async () => {
  const h = harness({ reloadAnswer: "none" });
  h.supervisor.start();
  const old = h.children[0]!;
  old.open(5001);
  h.supervisor.changed("extensions/messenger/src/rest.ts");
  await h.flush();
  assert.deepEqual(old.sent, [{ type: "reload-extensions", id: 1 }]);
  h.state.paused = true;
  h.fire(RELOAD_WAIT_MS);
  await h.flush();
  old.emit({ type: "reload-result", id: 1, outcome: "restart" });
  await h.supervisor.idle();

  assert.equal(h.children.length, 1);
  assert.deepEqual(h.routed, ["hold", "activate:5001"]);
});

test("deploy pause during preparation stops the replacement without releasing the old generation", async () => {
  const h = harness();
  h.supervisor.start();
  const old = h.children[0]!;
  old.open(5001);
  h.supervisor.requestSwap("settings changed");
  await h.flush();
  const candidate = h.children[1]!;
  h.state.paused = true;
  candidate.prepare(5002);
  await h.supervisor.idle();

  assert.deepEqual(old.sent, []);
  assert.deepEqual(candidate.sent, []);
  await candidate.exited;
  assert.deepEqual(h.routed, ["hold", "activate:5001"]);
});

test("deploy pause after database release starts does not interrupt the handover", async () => {
  const h = harness({ release: "none" });
  h.supervisor.start();
  const old = h.children[0]!;
  old.open(5001);
  h.supervisor.requestSwap("settings changed");
  await h.flush();
  const candidate = h.children[1]!;
  candidate.prepare(5002);
  await h.flush();
  assert.deepEqual(old.sent, [{ type: "drain", id: 2 }, { type: "release" }]);

  h.state.paused = true;
  old.emit({ type: "released" });
  old.exit(0);
  await h.flush();
  assert.deepEqual(candidate.sent, [{ type: "go" }]);
  candidate.open(5002);
  await h.supervisor.idle();
  assert.equal(h.routed.at(-1), "activate:5002");
});

test("a crashed process restarts after a delay; three starts that never open wait for a change, which starts it again", async () => {
  const h = harness();
  h.supervisor.start();
  h.children[0]!.open(5001);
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
  h.children[0]!.open(5001);
  await h.supervisor.stop();
  assert.deepEqual(h.children[0]!.signals, ["SIGTERM"]);
  h.supervisor.changed("packages/core/src/runtime.ts");
  await h.flush();
  h.fire(1_000);
  await h.supervisor.idle();
  assert.equal(h.children.length, 1);
});

test("stop terminates a preparing replacement and waits for its exit after the grace period", async () => {
  const h = harness({ exitOnSignal: false });
  h.supervisor.start();
  const old = h.children[0]!;
  old.open(5001);
  h.supervisor.changed("packages/core/src/runtime.ts");
  await h.flush();
  const candidate = h.children[1]!;

  let stopped = false;
  const stopping = h.supervisor.stop().then(() => {
    stopped = true;
  });
  old.exit(0);
  await h.flush();
  assert.equal(stopped, false, "shutdown must still be waiting for the candidate");
  assert.deepEqual(candidate.signals, ["SIGTERM"]);

  h.fire(STOP_GRACE_MS);
  await h.flush();
  assert.equal(stopped, false, "sending SIGKILL is not the same as observing exit");
  assert.deepEqual(candidate.signals, ["SIGTERM", "SIGKILL"]);
  candidate.exit(null, "SIGKILL");
  await stopping;
  await h.supervisor.idle();
  assert.equal(h.children.length, 2);
  assert.deepEqual(candidate.sent, []);
});

test("stop during the gate prevents a later requested swap from starting a child", async () => {
  const gate = Promise.withResolvers<void>();
  const h = harness({ gateWait: gate.promise });
  h.supervisor.start();
  h.children[0]!.open(5001);
  h.supervisor.requestSwap("settings changed");
  await h.flush();
  assert.equal(h.gates(), 1);
  await h.supervisor.stop();
  gate.resolve();
  await h.supervisor.idle();

  assert.equal(h.children.length, 1);
  assert.deepEqual(h.routed, ["hold", "activate:5001", "hold"], "no swap touches the proxy after shutdown");
});

test("a generation that asks for a swap (the page changed its settings) gets one after the gate; the gate and the pause can refuse it", async () => {
  const h = harness();
  h.supervisor.start();
  h.children[0]!.open(5001);
  h.children[0]!.emit({ type: "swap-requested", reason: "the page changed extension entry tool-read (scope main)" });
  await h.flush();
  assert.equal(h.children.length, 2, "the next generation starts");
  assert.equal(h.gates(), 1, "the new process loads the code on disk, so the code passes the gate first");
  assert.ok(h.lines.some((line) => line.includes("the page changed extension entry tool-read (scope main); swapping the process")));
  // Only the serving generation may ask: the one being prepared has nothing to replace yet.
  h.children[1]!.emit({ type: "swap-requested", reason: "early" });
  h.children[1]!.prepare(5002);
  await h.flush();
  assert.deepEqual(h.children[0]!.sent, [{ type: "drain", id: 2 }, { type: "release" }], "the same overlap as a core change");
  h.children[1]!.open(5002);
  await h.supervisor.idle();
  assert.equal(h.children.length, 2, "the early ask started nothing");

  const paused = harness({ paused: true });
  paused.supervisor.start();
  paused.children[0]!.open(5001);
  paused.children[0]!.emit({ type: "swap-requested", reason: "the page changed extension entry room (off)" });
  await paused.supervisor.idle();
  assert.equal(paused.children.length, 1, "deploy's pause marker holds a requested swap too");

  const failing = harness({ gate: false });
  failing.supervisor.start();
  failing.children[0]!.open(5001);
  failing.children[0]!.emit({ type: "swap-requested", reason: "the page changed extension entry room (off)" });
  await failing.supervisor.idle();
  assert.equal(failing.children.length, 1, "code that fails the gate does not ride in on a settings change");
  assert.ok(failing.lines.some((line) => line.startsWith("ERR") && line.includes("fails the gate")));
});

test("the supervisor's own swap request (the tailnet came up late) swaps after the gate, and does nothing once stopped", async () => {
  const h = harness();
  h.supervisor.start();
  h.children[0]!.open(5001);
  h.supervisor.requestSwap("the tailnet is up");
  await h.flush();
  assert.equal(h.children.length, 2, "the next generation starts, and reads the authority the supervisor now holds");
  assert.equal(h.gates(), 1);
  assert.ok(h.lines.some((line) => line.includes("the tailnet is up; swapping the process")));

  const stopped = harness();
  stopped.supervisor.start();
  stopped.children[0]!.open(5001);
  await stopped.supervisor.stop();
  stopped.supervisor.requestSwap("the tailnet is up");
  await stopped.supervisor.idle();
  assert.equal(stopped.children.length, 1);
});

// Each generation is told why it was started, so it can record its own open with the cause (process-telemetry.ts).
test("every generation is started with its number and why: first, a swap with its reason, a restart after a crash", async () => {
  const h = harness();
  h.supervisor.start();
  h.children[0]!.open(5001);
  h.supervisor.changed("packages/core/src/runtime.ts");
  await h.flush();
  h.children[1]!.prepare(5002);
  await h.flush();
  h.children[1]!.open(5002);
  await h.supervisor.idle();
  h.children[1]!.exit(1);
  await h.flush();
  h.fire(1_000);
  await h.supervisor.idle();
  assert.deepEqual(
    h.starts.map(({ generation, cause }) => [generation, cause]),
    [
      [1, "first"],
      [2, "swap"],
      [3, "restart"],
    ],
  );
  assert.equal(h.starts[1]!.reason, "the core changed", "the swap carries the supervisor's own reason");
  assert.deepEqual(processStartOf(JSON.stringify(h.starts[1])), h.starts[1], "what the environment carries reads back");
  assert.equal(processStartOf("not json"), undefined);
  assert.equal(processStartOf(JSON.stringify({ generation: 1, cause: "other" })), undefined);
});
