import type { Stall } from "./proxy.ts";
import type { ChildMessage, SupervisorMessage } from "./supervisor-protocol.ts";

// The supervisor keeps one Pivot process (main.ts) running and applies a change to the checkout while it runs:
// - a change to an extension package's code reloads the extensions inside the running process (main.ts reloadExtensions);
// - any other change to what the host runs (the core, the host, the extension API, the dependencies) swaps the process:
//   the next one is prepared while the old one still serves, and only then does the old one release the database.
// Both wait for the gate (type check and check-config) first; a change that fails it leaves the running process as it is.
// It also restarts a process that dies, with a doubling delay, and waits for the next change after three boots in a row
// that never opened, or after a settings error (exit 78), instead of spinning.
//
// The swap, in order: prepare the next generation (settings, extensions, webhook routes, its port; no database), hold
// the public port, tell the old generation to release the database, wait for `released`, tell the next one to `go`,
// and route the held connections to it when it says `ready`. A generation that fails to prepare never reaches the
// database, so the old one keeps serving and the port never moves.

export type ChangeKind = "extension" | "core";

// The supervisor's own code: supervisor-cli.ts and every file it imports. A swap only restarts the child
// (main.ts); this code keeps running in the supervisor process until the supervisor itself restarts.
const SUPERVISOR_OWN_FILES = new Set([
  "packages/host/src/supervisor-cli.ts",
  "packages/host/src/supervisor.ts",
  "packages/host/src/supervisor-protocol.ts",
  "packages/host/src/proxy.ts",
  "packages/host/src/tailnet.ts",
  "packages/host/src/paths.ts",
  "packages/host/src/log-stamp.ts",
]);

export function isSupervisorOwnFile(path: string): boolean {
  return SUPERVISOR_OWN_FILES.has(path);
}

const SUPERVISOR_RESTART_HINT = "restart the supervisor (launchctl kickstart -k, or Ctrl-C and npm run start:dev)";

// What a path (relative to the repository root, `/`-separated) changes. Undefined: nothing the host runs.
export function classifyChange(path: string): ChangeKind | undefined {
  const parts = path.split("/");
  const name = parts.at(-1) ?? "";
  if (name === "" || name.startsWith(".") || name.endsWith("~") || /\.(swp|swx|tmp)$/.test(name) || /^\d+$/.test(name)) return undefined;
  if (parts.some((part) => part === "node_modules" || part === "test" || part.startsWith("."))) return undefined;
  if (parts.length === 1) return ["package.json", "package-lock.json", "tsconfig.json"].includes(name) ? "core" : undefined;
  const [area, pkg] = parts;
  if (area === "extensions" && pkg !== undefined && parts.length > 2) return parts.length === 3 && name === "package.json" ? "core" : "extension";
  // The end-to-end harness runs in its own process; the host never loads it.
  if (area === "packages" && pkg !== undefined && pkg !== "e2e" && parts.length > 2) return "core";
  return undefined;
}

export interface ChildProcess {
  send(message: SupervisorMessage): void;
  // Signals the process; resolves nothing. `exited` settles once it is gone.
  kill(signal: NodeJS.Signals): void;
  readonly exited: Promise<{ readonly code: number | null; readonly signal: NodeJS.Signals | null }>;
  onMessage(listener: (message: ChildMessage) => void): void;
}

// What the supervisor needs of the public port (proxy.ts). Absent: `server.enabled: false`, so nothing is bound at
// all and no connection exists to hold (structure 01, answer 4b).
export interface ProxyControl {
  activate(upstreamPort: number): void;
  hold(): void;
  stall(why: Stall): void;
}

export interface SupervisorDeps {
  spawn(): ChildProcess;
  readonly proxy?: ProxyControl;
  // Type check and offline settings check. `output` is shown when it fails.
  gate(): Promise<{ readonly ok: boolean; readonly output: string }>;
  // True while scripts/deploy.sh is switching the checkout: changes are seen but not applied.
  paused(): boolean;
  delay(ms: number): Promise<void>;
  log(line: string): void;
  logError(line: string): void;
  // Keys among the settings only the supervisor reads (server.tailscale.*, server.port, server.maxPending) that
  // differ right now from what the supervisor started with. Checked at the moment of a swap, since only a
  // supervisor restart picks them up. Absent: nothing to check against.
  restartOnlySettingsChanged?(): readonly string[];
}

// Fixed by the code, not tunables: how long a burst of saves is gathered, how long a closing process may take before it is
// killed (launchd's ExitTimeOut is 30 s), how long a reload may take, and the crash restart delays.
export const SETTLE_MS = 300;
export const STOP_GRACE_MS = 25_000;
export const RELOAD_WAIT_MS = 60_000;
// How long the next generation may take to load its settings, compose its extensions and bind its port.
export const PREPARE_WAIT_MS = 60_000;
const RESTART_DELAYS_MS = [1_000, 2_000, 4_000];
const FAILED_BOOTS_BEFORE_WAITING = 3;
const CONFIG_EXIT_CODE = 78;

interface Running {
  readonly child: ChildProcess;
  readonly generation: number;
  ready: boolean;
  // The loopback port it serves on, null when it serves nothing; undefined until it says `prepared`.
  listenPort?: number | null;
  // True once the supervisor itself asked it to stop: its exit is not a crash.
  stopping: boolean;
  // Settles true when the generation says `prepared`, false when it exits first.
  readonly prepared: Promise<boolean>;
  // Settles once the generation no longer holds the database: it said `released`, or it is gone.
  readonly released: Promise<void>;
}

interface Signal<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}

function signal<T>(): Signal<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => (resolve = settle));
  return { promise, resolve };
}

export interface Supervisor {
  start(): void;
  // A file under the repository changed (relative path).
  changed(path: string): void;
  // Stops the process and resolves once it is gone. Nothing restarts after this.
  stop(): Promise<void>;
  signal(signal: NodeJS.Signals): void;
  // Something only a new generation picks up changed in the supervisor (the tailnet came up late): swap after the
  // gate, as a generation's own ask does. With nothing running, the next start picks it up anyway.
  requestSwap(reason: string): void;
  // Settles when the change and restart work queued so far has run; for tests.
  idle(): Promise<void>;
}

export function createSupervisor(deps: SupervisorDeps): Supervisor {
  // The generation the proxy may route to: the only one that may hold the database.
  let running: Running | undefined;
  // A generation being prepared for a swap, while `running` still serves.
  let next: Running | undefined;
  let generation = 0;
  let failedBoots = 0;
  let stopped = false;
  let waitingForChange = false;
  let pending: { extension: boolean; core: boolean; ownCode: boolean } = { extension: false, core: false, ownCode: false };
  let settle: Promise<void> | undefined;
  let work: Promise<void> = Promise.resolve();
  let reloadId = 0;
  const reloads = new Map<number, (message: ChildMessage) => void>();

  const queue = (step: () => Promise<void>): Promise<void> => {
    work = work.then(step).catch((error: unknown) => deps.logError(`pivot-supervisor: ${error instanceof Error ? error.message : String(error)}`));
    return work;
  };

  // Where the proxy sends traffic for a generation that is open: its port, or the constant "disabled" answer when it
  // bound none.
  function route(entry: Running): void {
    if (typeof entry.listenPort === "number") deps.proxy?.activate(entry.listenPort);
    else deps.proxy?.stall({ kind: "disabled" });
  }

  function launch(role: "live" | "next"): Running {
    generation += 1;
    const child = deps.spawn();
    const prepared = signal<boolean>();
    const released = signal<void>();
    const entry: Running = { child, generation, ready: false, stopping: false, prepared: prepared.promise, released: released.promise };
    if (role === "live") running = entry;
    else next = entry;
    deps.log(`pivot-supervisor: started process ${entry.generation}${role === "next" ? " to take over" : ""}`);
    child.onMessage((message) => {
      if (message.type === "prepared") {
        entry.listenPort = message.listenPort;
        prepared.resolve(true);
        // Nothing to overlap with (a first start or a crash restart): it may open the database at once.
        if (running === entry) child.send({ type: "go" });
        return;
      }
      if (message.type === "ready") {
        entry.listenPort = message.listenPort;
        prepared.resolve(true);
        if (!entry.ready) deps.log(`pivot-supervisor: process ${entry.generation} is open`);
        entry.ready = true;
        failedBoots = 0;
        if (running === entry) route(entry);
        return;
      }
      if (message.type === "released") {
        deps.log(`pivot-supervisor: process ${entry.generation} released the database`);
        released.resolve();
        return;
      }
      if (message.type === "swap-requested") {
        // Only the generation that serves may ask; one being prepared has nothing to replace.
        if (running === entry && !stopped) void queue(() => requestedSwap(message.reason));
        return;
      }
      reloads.get(message.id)?.(message);
    });
    void child.exited.then((exit) => {
      prepared.resolve(false);
      released.resolve();
      exited(entry, exit);
    });
    return entry;
  }

  function exited(entry: Running, exit: { code: number | null; signal: NodeJS.Signals | null }): void {
    const how = exit.signal ? `signal ${exit.signal}` : `exit ${exit.code}`;
    // A generation that died while being prepared never held anything: the one that serves keeps serving, and `swap`
    // says so. Its exit is not a crash of Pivot.
    if (next === entry) {
      next = undefined;
      return;
    }
    if (running === entry) running = undefined;
    for (const [id, resolve] of reloads) {
      reloads.delete(id);
      resolve({ type: "reload-result", id, outcome: "restart", detail: "the process exited" });
    }
    if (entry.stopping || stopped) return;
    if (exit.code === CONFIG_EXIT_CODE) {
      waitingForChange = true;
      const line = `pivot-supervisor: process ${entry.generation} stopped on its settings (${how}); waiting for a change`;
      deps.logError(line);
      deps.proxy?.stall({ kind: "failed", diagnostics: line });
      return;
    }
    if (!entry.ready) failedBoots += 1;
    if (failedBoots >= FAILED_BOOTS_BEFORE_WAITING) {
      waitingForChange = true;
      const line = `pivot-supervisor: process ${entry.generation} ended (${how}); ${failedBoots} starts in a row never opened, waiting for a change`;
      deps.logError(line);
      deps.proxy?.stall({ kind: "failed", diagnostics: line });
      return;
    }
    const wait = RESTART_DELAYS_MS[Math.min(failedBoots, RESTART_DELAYS_MS.length - 1)]!;
    deps.logError(`pivot-supervisor: process ${entry.generation} ended (${how}); restarting in ${wait} ms`);
    // The hold queue rides through the restart delays: a request that arrives meanwhile waits instead of being refused.
    deps.proxy?.hold();
    void queue(async () => {
      await deps.delay(wait);
      if (!stopped && running === undefined && !waitingForChange) launch("live");
    });
  }

  // The old generation gives up the database while the next one waits: it closes the core, answers `released` and
  // exits on its own. A generation that does not answer in the grace period is killed, because the next one cannot
  // open a database a dead-but-present process may still hold.
  async function release(entry: Running): Promise<void> {
    entry.stopping = true;
    entry.child.send({ type: "release" });
    const freed = await Promise.race([entry.released.then(() => true), deps.delay(STOP_GRACE_MS).then(() => false)]);
    if (!freed) {
      deps.logError(`pivot-supervisor: process ${entry.generation} did not release the database in ${STOP_GRACE_MS} ms; killing it`);
      entry.child.kill("SIGKILL");
      await entry.child.exited;
      return;
    }
    void ensureGone(entry);
  }

  // A released generation still has its own teardown to finish (telemetry, extensions). It holds nothing the next one
  // needs, so the swap does not wait for it; it is only killed if it never leaves.
  async function ensureGone(entry: Running): Promise<void> {
    const gone = await Promise.race([entry.child.exited.then(() => true), deps.delay(STOP_GRACE_MS).then(() => false)]);
    if (gone) return;
    deps.logError(`pivot-supervisor: process ${entry.generation} released the database but did not exit in ${STOP_GRACE_MS} ms; killing it`);
    entry.child.kill("SIGKILL");
  }

  async function stopChild(): Promise<void> {
    const entry = running;
    if (!entry) return;
    entry.stopping = true;
    entry.child.kill("SIGTERM");
    const gone = await Promise.race([entry.child.exited.then(() => true), deps.delay(STOP_GRACE_MS).then(() => false)]);
    if (!gone) {
      deps.logError(`pivot-supervisor: process ${entry.generation} did not close in ${STOP_GRACE_MS} ms; killing it`);
      entry.child.kill("SIGKILL");
      await entry.child.exited;
    }
  }

  async function swap(reason: string): Promise<void> {
    deps.log(`pivot-supervisor: ${reason}; swapping the process`);
    const stale = deps.restartOnlySettingsChanged?.() ?? [];
    if (stale.length > 0)
      deps.log(`pivot-supervisor: ${stale.join(", ")} changed; only a supervisor restart applies ${stale.length === 1 ? "it" : "them"}`);
    const old = running;
    // Nothing is serving, so there is nothing to overlap with: start one and hold the port until it opens.
    if (old === undefined || !old.ready) {
      deps.proxy?.hold();
      await stopChild();
      if (stopped) return;
      waitingForChange = false;
      failedBoots = 0;
      launch("live");
      return;
    }
    const candidate = launch("next");
    const prepared = await Promise.race([candidate.prepared, deps.delay(PREPARE_WAIT_MS).then(() => false)]);
    if (!prepared || stopped) {
      next = undefined;
      candidate.stopping = true;
      candidate.child.kill("SIGKILL");
      if (!stopped) deps.logError(`pivot-supervisor: process ${candidate.generation} never prepared; process ${old.generation} keeps serving`);
      return;
    }
    // Past here the change has loaded, composed and bound. Only the database is left to hand over.
    deps.proxy?.hold();
    await release(old);
    next = undefined;
    if (stopped) {
      candidate.stopping = true;
      candidate.child.kill("SIGTERM");
      return;
    }
    running = candidate;
    waitingForChange = false;
    failedBoots = 0;
    candidate.child.send({ type: "go" });
  }

  // The same checks a code change passes: the new process loads whatever code is on disk now, so a change that failed
  // the gate must not ride in on a settings click. The settings file is already written either way, and the next swap
  // that passes applies it.
  async function requestedSwap(reason: string): Promise<void> {
    if (stopped) return;
    if (deps.paused()) {
      deps.log(`pivot-supervisor: ${reason} while deploy holds the pause marker; not applying it`);
      return;
    }
    const gate = await deps.gate();
    if (!gate.ok) {
      deps.logError(`pivot-supervisor: ${reason}, but the code on disk fails the gate; the running process stays as it is\n${gate.output.trim()}`);
      return;
    }
    await swap(reason);
  }

  async function reload(entry: Running): Promise<ChildMessage> {
    const id = ++reloadId;
    const answer = new Promise<ChildMessage>((resolve) => reloads.set(id, resolve));
    entry.child.send({ type: "reload-extensions", id });
    const result = await Promise.race([answer, deps.delay(RELOAD_WAIT_MS).then(() => undefined)]);
    reloads.delete(id);
    return result ?? { type: "reload-result", id, outcome: "restart", detail: `no answer in ${RELOAD_WAIT_MS} ms` };
  }

  async function apply(): Promise<void> {
    const change = pending;
    pending = { extension: false, core: false, ownCode: false };
    if (!change.extension && !change.core) return;
    if (stopped) return;
    if (change.ownCode) deps.log(`pivot-supervisor: its own code changed; ${SUPERVISOR_RESTART_HINT} to apply it`);
    if (deps.paused()) {
      deps.log("pivot-supervisor: a change arrived while deploy holds the pause marker; not applying it");
      return;
    }
    const gate = await deps.gate();
    if (!gate.ok) {
      deps.logError(`pivot-supervisor: the change fails the gate; the running process stays as it is\n${gate.output.trim()}`);
      return;
    }
    const entry = running;
    if (change.core || entry === undefined || !entry.ready) {
      await swap(change.core ? "the core changed" : entry === undefined ? "no process is running" : "the process is not open yet");
      return;
    }
    const result = await reload(entry);
    if (result.type !== "reload-result") return;
    if (result.outcome === "reloaded") deps.log(`pivot-supervisor: extensions reloaded in process ${entry.generation}`);
    else if (result.outcome === "restart") await swap(`the extension change needs a new process (${result.detail ?? "no detail"})`);
    else deps.logError(`pivot-supervisor: the extension reload failed; the previous extensions keep running (${result.detail ?? "no detail"})`);
  }

  return {
    start() {
      deps.proxy?.hold();
      launch("live");
    },
    changed(path) {
      const kind = classifyChange(path);
      if (kind === undefined || stopped) return;
      pending[kind] = true;
      if (isSupervisorOwnFile(path)) pending.ownCode = true;
      if (settle) return;
      settle = deps.delay(SETTLE_MS).then(() => {
        settle = undefined;
        return queue(apply);
      });
    },
    async stop() {
      stopped = true;
      deps.proxy?.hold();
      await stopChild();
    },
    signal(signal) {
      running?.child.kill(signal);
    },
    requestSwap(reason) {
      if (running !== undefined && !stopped) void queue(() => requestedSwap(reason));
    },
    async idle() {
      for (;;) {
        const before = work;
        await settle;
        await work;
        if (before === work && settle === undefined) return;
      }
    },
  };
}
