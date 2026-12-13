import type { Stall } from "./proxy.ts";
import { type ChildProcess, release, type Running, stopChild } from "./supervisor-child.ts";
import type { ChildMessage, ProcessStart } from "./supervisor-protocol.ts";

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

type ChangeKind = "extension" | "core";

// The supervisor's own code: supervisor-cli.ts and every file it imports. A swap only restarts the child
// (main.ts); this code keeps running in the supervisor process until the supervisor itself restarts.
const SUPERVISOR_OWN_FILES = new Set([
  "packages/host/src/supervisor-cli.ts",
  "packages/host/src/console-page.ts",
  "packages/host/src/supervisor.ts",
  "packages/host/src/supervisor-child.ts",
  "packages/host/src/supervisor-protocol.ts",
  "packages/host/src/proxy.ts",
  "packages/host/src/tailnet.ts",
  "packages/host/src/paths.ts",
  "packages/host/src/log-stamp.ts",
  "packages/host/src/log-rotate.ts",
]);

function isSupervisorOwnFile(path: string): boolean {
  return SUPERVISOR_OWN_FILES.has(path);
}

const SUPERVISOR_RESTART_HINT = "restart the supervisor (launchctl kickstart -k, or Ctrl-C and pnpm run start:dev)";

// What a path (relative to the repository root, `/`-separated) changes. Undefined: nothing the host runs.
export function classifyChange(path: string): ChangeKind | undefined {
  const parts = path.split("/");
  const name = parts.at(-1) ?? "";
  if (name === "" || name.startsWith(".") || name.endsWith("~") || /\.(swp|swx|tmp)$/.test(name) || /^\d+$/.test(name)) return undefined;
  if (parts.some((part) => part === "node_modules" || part === "test" || part.startsWith("."))) return undefined;
  // The console page's build output: the gate writes it, so it is no change of its own.
  if (parts[0] === "packages" && parts[1] === "console" && parts[2] === "dist") return undefined;
  // The lock and the workspace list change what is installed, so the process is rebuilt like a changed manifest is.
  if (parts.length === 1) return ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "tsconfig.json"].includes(name) ? "core" : undefined;
  const [area, pkg] = parts;
  if (area === "extensions" && pkg !== undefined && parts.length > 2) return parts.length === 3 && name === "package.json" ? "core" : "extension";
  // The end-to-end harness runs in its own process; the host never loads it.
  if (area === "packages" && pkg !== undefined && pkg !== "e2e" && parts.length > 2) return "core";
  return undefined;
}

// What the supervisor needs of the public port (proxy.ts). Absent: `server.enabled: false`, so nothing is bound at
// all and no connection exists to hold (structure 01, answer 4b).
export interface ProxyControl {
  activate(upstreamPort: number): void;
  hold(): void;
  stall(why: Stall): void;
}

export interface SupervisorDeps {
  spawn(start: ProcessStart): ChildProcess;
  readonly proxy?: ProxyControl;
  // Offline settings check, with a type check when running from a checkout.
  gate(): Promise<{ readonly ok: boolean; readonly output: string }>;
  // Blocks new reloads and swaps, but does not interrupt a database handover already in progress: a deploy holds the
  // tree, or an update is prepared and waits for the person to choose when it activates (update-apply.ts).
  paused(): boolean;
  delay(ms: number): Promise<void>;
  log(line: string): void;
  logError(line: string): void;
  // Keys among the settings only the supervisor reads (server.tailscale.*, server.port, server.maxPending) that
  // differ right now from what the supervisor started with. Checked at the moment of a swap, since only a
  // supervisor restart picks them up. Absent: nothing to check against.
  restartOnlySettingsChanged?(): readonly string[];
}

// How long to gather a burst of saves, wait for a reload or preparation, and delay after a crash.
export const SETTLE_MS = 300;
export const RELOAD_WAIT_MS = 60_000;
// How long the next generation may take to load its settings, compose its extensions and bind its port.
const PREPARE_WAIT_MS = 60_000;
const RESTART_DELAYS_MS = [1_000, 2_000, 4_000];
const FAILED_BOOTS_BEFORE_WAITING = 3;
const CONFIG_EXIT_CODE = 78;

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
  // Stops the serving and preparing processes and resolves once both are gone. Nothing restarts after this.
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

  // A live launch has no previous database owner to wait for: `prepared` can send `go` directly.
  function launch(role: "live" | "next", cause: ProcessStart["cause"], reason?: string): Running {
    generation += 1;
    const child = deps.spawn({ generation, cause, ...(reason === undefined ? {} : { reason }) });
    const prepared = signal<boolean>();
    const released = signal<void>();
    const entry: Running = { child, generation, ready: false, stopping: false, prepared: prepared.promise, released: released.promise };
    if (role === "live") running = entry;
    else next = entry;
    deps.log(`pivot-supervisor: started process ${entry.generation}${role === "next" ? " to take over" : ""}`);
    child.onMessage((message) => {
      if ((stopped || entry.stopping) && (message.type === "prepared" || message.type === "ready")) return;
      if (message.type === "prepared") {
        entry.listenPort = message.listenPort;
        prepared.resolve(true);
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
    // The swap handles a candidate's exit; only the live generation uses the crash policy here.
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
      if (!stopped && running === undefined && !waitingForChange) launch("live", "restart");
    });
  }

  function changeBlocked(reason: string): boolean {
    if (stopped) return true;
    if (!deps.paused()) return false;
    deps.log(`pivot-supervisor: ${reason} while a pause marker holds this tree (a deploy, or an update waiting for its restart); not applying it`);
    return true;
  }

  async function swap(reason: string): Promise<void> {
    if (changeBlocked(reason)) return;
    deps.log(`pivot-supervisor: ${reason}; swapping the process`);
    const stale = deps.restartOnlySettingsChanged?.() ?? [];
    if (stale.length > 0)
      deps.log(`pivot-supervisor: ${stale.join(", ")} changed; only a supervisor restart applies ${stale.length === 1 ? "it" : "them"}`);
    const old = running;
    // Nothing is serving, so there is nothing to overlap with: start one and hold the port until it opens.
    if (old === undefined || !old.ready) {
      deps.proxy?.hold();
      await stopChild(deps, old);
      if (stopped) return;
      waitingForChange = false;
      failedBoots = 0;
      launch("live", "swap", reason);
      return;
    }
    const candidate = launch("next", "swap", reason);
    const prepared = await Promise.race([candidate.prepared, deps.delay(PREPARE_WAIT_MS).then(() => false)]);
    if (stopped) return;
    if (!prepared || next !== candidate) {
      if (next === candidate) await stopChild(deps, candidate, "SIGKILL");
      const failure = prepared ? "exited after preparing" : "never prepared";
      if (!stopped) deps.logError(`pivot-supervisor: process ${candidate.generation} ${failure}; process ${old.generation} keeps serving`);
      return;
    }
    if (changeBlocked(reason)) {
      await stopChild(deps, candidate);
      return;
    }
    // Once the old process starts releasing, a pause must not leave the port held with nobody to serve it.
    deps.proxy?.hold();
    await release(deps, old);
    finishHandover(candidate);
  }

  function finishHandover(candidate: Running): void {
    if (stopped) return;
    waitingForChange = false;
    failedBoots = 0;
    if (next !== candidate) {
      deps.logError(`pivot-supervisor: process ${candidate.generation} exited during handover; starting a fresh process`);
      launch("live", "restart");
      return;
    }
    next = undefined;
    running = candidate;
    candidate.child.send({ type: "go" });
  }

  // The same checks a code change passes: the new process loads whatever code is on disk now, so a change that failed
  // the gate must not ride in on a settings click. The settings file is already written either way, and the next swap
  // that passes applies it.
  async function requestedSwap(reason: string): Promise<void> {
    if (changeBlocked(reason)) return;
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
    if (changeBlocked("a change arrived")) return;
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
    if (changeBlocked("an extension change arrived")) return;
    const result = await reload(entry);
    if (result.type !== "reload-result") return;
    if (result.outcome === "reloaded") deps.log(`pivot-supervisor: extensions reloaded in process ${entry.generation}`);
    else if (result.outcome === "restart") await swap(`the extension change needs a new process (${result.detail ?? "no detail"})`);
    else deps.logError(`pivot-supervisor: the extension reload failed; the previous extensions keep running (${result.detail ?? "no detail"})`);
  }

  return {
    start() {
      if (stopped) return;
      deps.proxy?.hold();
      launch("live", "first");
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
      await Promise.all([stopChild(deps, running), stopChild(deps, next)]);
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
