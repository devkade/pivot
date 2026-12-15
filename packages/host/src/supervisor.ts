import { classifyChange, INSTALLED_LOCK, planUpdate } from "./update/plan.ts";
export { classifyChange } from "./update/plan.ts";
import type { Stall } from "./proxy.ts";
import { type ChildProcess, release, type Running, stopChild } from "./supervisor-child.ts";
import { type ChildMessage, DISK_RESTART, type ProcessStart } from "./supervisor-protocol.ts";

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

const SUPERVISOR_RESTART_HINT = "restart the supervisor (launchctl kickstart -k, or Ctrl-C and pnpm run start:dev)";

// What the supervisor needs of the public port (proxy.ts). Absent: `server.enabled: false`, so nothing is bound at
// all and no connection exists to hold (structure 01, answer 4b).
export interface ProxyControl {
  activate(upstreamPort: number): void;
  hold(reason?: "crash"): void;
  stall(why: Stall): void;
}

type Stage = "preparing" | "draining" | "releasing" | "routing" | "active" | "restoring" | "restored" | "cancelled" | "failed";

interface GateResult {
  readonly pageHashes?: Record<string, string>;
  readonly changes?: readonly string[];
  readonly spawn?: (start: ProcessStart) => ChildProcess;
  readonly source?: string;
  readonly verify?: () => Promise<void>;
  readonly current?: () => Promise<boolean>;
  readonly ok: boolean;
  readonly output: string;
  readonly api?: readonly [number, number];
  readonly publish?: (stillCurrent: () => boolean, replacing?: boolean) => Promise<void>;
  readonly discard?: () => Promise<void>;
  readonly target?: string;
  readonly requestId?: string;
}

export interface SupervisorDeps {
  spawn(start: ProcessStart, recovery?: boolean, source?: string): ChildProcess;
  // How long a port hold may last before it answers the retryable 503 instead of waiting (#705). Absent: HOLD_BUDGET_MS.
  readonly holdBudgetMs?: number;
  devUpdate?(reason: string, run: (gate: GateResult, restart: boolean, extensions: boolean) => Promise<{ generation: number; switched: boolean }>): Promise<void>;
  readonly handover?: {
    record(stage: Stage, generation: number, gate: GateResult, failure?: string): Promise<void>;
    readonly version?: string;
    compatible?(port: number | null, generation: number, api: readonly [number, number]): Promise<boolean>;
    refresh?(extensions: boolean, source?: string): Promise<void>;
    probe(port: number | null, publicPath: boolean, recovery: boolean, generation: number): Promise<void>;
    readonly backup: string;
  };
  readonly proxy?: ProxyControl;
  // A checkout watcher waits for the operator to install the lock on disk.
  installOwed?(): Promise<boolean>;
  applied?(paths: ReadonlySet<string>): Promise<boolean>;
  fileVersion?(path: string): string | undefined;
  // Explicit swaps build by default. A save rebuilds only when Console inputs changed.
  gate(buildPage?: boolean, reason?: string, restart?: boolean): Promise<GateResult>;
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
// Each stage after the database is released has its own bound, and nothing bounds their sum, so a handover that stalls can
// keep a client waiting for minutes. Past this budget the port answers the retryable 503 at once and the handover gives up
// the waiting it can still give up: before the database is released the old generation resumes, after it the candidate is
// stopped and the previous generation is recovered. Measured holds on the 2026-12-15 snapshot (#705): p50 6.6 s, p90
// 10.8 s, p99 60 s, so an ordinary handover never reaches it.
/** How long the port may hold connections while no generation serves them, before it answers the retryable 503. */
export const HOLD_BUDGET_MS = 20_000;
const RESTART_DELAYS_MS = [1_000, 2_000, 4_000];
const FAILED_BOOTS_BEFORE_WAITING = 3;
const CONFIG_EXIT_CODE = 78;
const DRAIN_WAIT_MS = 5_000;
class RetryHandover extends Error {}
// A handover that passed its hold budget. Retrying it at once would stall the port again, so this never asks for one.
class HoldBudget extends Error {}

interface Signal<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}

function signal<T>(): Signal<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => (resolve = settle));
  return { promise, resolve };
}

// How long one port hold may last before it answers the retryable 503 instead of keeping clients queued (#705).
interface HoldWindow {
  // Set once the budget passed: from then on the port answers 503 handover itself.
  readonly over: boolean;
  // "over" when the budget ran out before the work settled.
  within<T>(work: Promise<T>): Promise<T | "over">;
  // The port stopped holding for this swap: a budget that has not passed yet never answers for it afterwards.
  done(): void;
}

function holdWindow(deps: SupervisorDeps, budget: number, generation: number): HoldWindow {
  let passed!: () => void;
  const expired = new Promise<"over">((resolve) => (passed = () => resolve("over")));
  let over = false;
  let ended = false;
  void deps.delay(budget).then(() => {
    if (ended) return;
    over = true;
    passed();
    // Answer the held connections at once instead of leaving each of them to its own deadline, and say so once: a
    // person reading the log learns which process kept the port.
    deps.proxy?.stall({ kind: "handover" });
    deps.logError(`pivot-supervisor: the handover from process ${generation} passed its ${budget} ms hold budget; the port answers 503 handover until a generation takes it`);
  });
  return {
    get over() { return over; },
    within: (work) => Promise.race([work, expired]),
    done() { ended = true; },
  };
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
  let halted = false;
  let recovered = false;
  let waitingForChange = false;
  let pending = new Set<string>();
  const observed = new Map<string, string>();
  let deferred = new Set<string>();
  let settle: Promise<void> | undefined;
  let work: Promise<void> = Promise.resolve();
  let reloadId = 0;
  const reloads = new Map<number, (message: ChildMessage) => void>();

  // The gate can already have advanced the checkout. Never let the normal crash
  // policy launch it while a handover owns the running process.
  let owner: Running | undefined;
  const queue = (step: () => Promise<void>): Promise<void> => {
    work = work.then(async () => {
      owner = running?.ready ? running : undefined;
      try {
        await step();
      } finally {
        const previous = owner;
        owner = undefined;
        if (previous && !running && !stopped && !halted) {
          halted = true;
          const diagnostics = `process ${previous.generation} exited during preparation. Handover stopped. Recovery files: ${deps.handover?.backup ?? "unknown"}`;
          deps.logError(diagnostics);
          deps.proxy?.stall({ kind: "failed", diagnostics });
          await deps.handover?.record("failed", previous.generation, { ok: false, output: diagnostics }, diagnostics);
        }
      }
    }).catch((error: unknown) => deps.logError(`pivot-supervisor: ${error instanceof Error ? error.message : String(error)}`));
    return work;
  };

  // Where the proxy sends traffic for a generation that is open: its port, or the constant "disabled" answer when it
  // bound none.
  function route(entry: Running): void {
    if (typeof entry.listenPort === "number") deps.proxy?.activate(entry.listenPort);
    else deps.proxy?.stall({ kind: "disabled" });
  }

  // A live launch has no previous database owner to wait for: `prepared` can send `go` directly.
  function launch(role: "live" | "next", cause: ProcessStart["cause"], reason?: string, recovery = false, source?: string, spawn = deps.spawn): Running {
    generation += 1;
    const child = spawn({ generation, cause, ...(reason === undefined ? {} : { reason }) }, recovery || (role === "live" && recovered), source);
    const prepared = signal<boolean>();
    const released = signal<boolean>();
    const opened = signal<boolean>();
    const activated = signal<boolean>();
    const entry: Running = { child, generation, ready: false, stopping: false, prepared: prepared.promise, released: released.promise, opened: opened.promise, activated: activated.promise };
    if (role === "live") running = entry;
    else next = entry;
    deps.log(`pivot-supervisor: started process ${entry.generation}${role === "next" ? " to take over" : ""}`);
    child.onMessage((message) => {
      if ((stopped || entry.stopping) && (message.type === "prepared" || message.type === "ready")) return;
      if (message.type === "prepared") {
        entry.listenPort = message.listenPort;
        entry.version = message.version ?? "";
        if (deps.handover && (message.generation !== entry.generation || !entry.version)) {
          prepared.resolve(false);
          return;
        }
        prepared.resolve(true);
        if (running === entry) child.send({ type: "go" });
        return;
      }
      if (message.type === "ready") {
        entry.listenPort = message.listenPort;
        opened.resolve(true);
        if (!entry.ready) deps.log(`pivot-supervisor: process ${entry.generation} is open`);
        entry.ready = true;
        failedBoots = 0;
        if (running === entry) route(entry);
        return;
      }
      if (message.type === "released") {
        deps.log(`pivot-supervisor: process ${entry.generation} released the database`);
        released.resolve(true);
        return;
      }
      if (message.type === "swap-requested") {
        // Only the generation that serves may ask; one being prepared has nothing to replace.
        if (running === entry && !stopped) void queue(async () => {
          if (running !== entry && !message.reason.startsWith("dev-v2 ")) return;
          try {
            await requestedSwap(message.reason);
          } finally {
            if (running === entry && !stopped && message.reason === DISK_RESTART) child.send({ type: "swap-failed" });
          }
        });
        return;
      }
      if (message.type === "activated") return activated.resolve(true);
      if (message.type === "reload-result") reloads.get(message.id)?.(message);
      else if (entry.drain?.id === message.id) entry.drain.resolve(message.type === "drained");
    });
    void child.exited.then((exit) => {
      prepared.resolve(false);
      released.resolve(false);
      opened.resolve(false);
      activated.resolve(false);
      entry.drain?.resolve(false);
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
    if (owner === entry) {
      deps.proxy?.hold();
      return;
    }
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
    // Cold restart also covers the backoff and loading a new host from scratch.
    deps.proxy?.hold("crash");
    void queue(async () => {
      await deps.delay(wait);
      if (!stopped && running === undefined && !waitingForChange) launch("live", "restart");
    });
  }

  function changeBlocked(reason: string): boolean {
    if (stopped || halted) return true;
    if (!deps.paused()) return false;
    deps.log(`pivot-supervisor: ${reason} while a pause marker holds this tree (a deploy, or an update waiting for its restart); not applying it`);
    return true;
  }

  async function publish(gate: GateResult, candidate?: Running): Promise<boolean> {
    if (changeBlocked("publishing the page")) return false;
    try {
      await gate.publish?.(() => !stopped && (!candidate || next === candidate), !!candidate);
      return true;
    } catch (error) {
      deps.logError(`pivot-supervisor: page publication failed: ${String(error)}`);
      return false;
    }
  }

  function restartRequired(): boolean {
    const stale = deps.restartOnlySettingsChanged?.() ?? [];
    if (!stale.length) return false;
    deps.log(`pivot-supervisor: ${stale.join(", ")} changed; only a supervisor restart applies ${stale.length === 1 ? "it" : "them"}`);
    return true;
  }

  async function swap(reason: string, gate: GateResult): Promise<void> {
    let attempt = gate;
    for (let retry = 0; ; retry++) {
      try {
        if (await handover(reason, attempt) !== "retry") return;
      } finally {
        if (attempt !== gate) await attempt.discard?.();
      }
      if (retry === 2 || stopped || halted || !running?.ready) return;
      await deps.delay(SETTLE_MS);
      if (changeBlocked(reason) || deferred.size || await deps.installOwed?.()) return;
      owner = running;
      deps.log(`pivot-supervisor: retrying handover (${retry + 1}/2)`);
      // A tab's candidate stays pinned. Only a disk change can pick up a newer checked tree.
      if (!gate.requestId) {
        const batch = planUpdate({ source: "watcher", paths: pending, active: { installOwed: false }, target: {} });
        if (batch.blocks.length) return;
        pending.clear();
        attempt = await deps.gate(true, reason);
        if (!attempt.ok) return deps.logError(`pivot-supervisor: retry failed the gate: ${attempt.output}`);
      }
    }
  }

  async function handover(reason: string, gate: GateResult): Promise<"retry" | void> {
    if (changeBlocked(reason)) return;
    if (restartRequired()) return;
    deps.log(`pivot-supervisor: ${reason}; swapping the process`);
    const old = running;
    // Nothing is serving, so there is nothing to overlap with: start one and hold the port until it opens.
    if (old && !old.ready) return;
    if (old === undefined) {
      if (owner || !(await publish(gate))) return;
      deps.proxy?.hold();
      await stopChild(deps, old);
      if (stopped || running) return;
      waitingForChange = false;
      failedBoots = 0;
      launch("live", "restart", reason);
      return;
    }
    const record = (stage: Stage, active: number, failure?: string) => deps.handover?.record(stage, active, gate, failure);
    const budget = deps.holdBudgetMs ?? HOLD_BUDGET_MS;
    if (deps.handover) await record("preparing", old.generation);
    if (stopped || old !== running) return;
    let candidate: Running;
    try {
      candidate = launch("next", "swap", reason, false, gate.source, gate.spawn);
    } catch (error) {
      const failure = `candidate launch failed: ${String(error)}`;
      deps.logError(`pivot-supervisor: ${failure}`);
      await record("cancelled", old.generation, failure);
      if (gate.spawn && running === old) return "retry";
      return;
    }
    const prepared = await Promise.race([candidate.prepared, deps.delay(PREPARE_WAIT_MS).then(() => false)]);
    if (stopped) return;
    if (!prepared || next !== candidate) {
      if (next === candidate) await stopChild(deps, candidate, "SIGKILL");
      const failure = prepared ? "exited after preparing" : "never prepared";
      if (!stopped) deps.logError(`pivot-supervisor: process ${candidate.generation} ${failure}; process ${old.generation} keeps serving`);
      await record("cancelled", old.generation, failure);
      if (gate.spawn || (gate.current && !await gate.current())) return "retry";
      return;
    }
    const id = candidate.generation;
    const drained = signal<boolean>();
    // The budget starts when the port starts holding: before that the old generation still serves every request. One
    // budget covers the drain, the release and the candidate's open, because it is the sum of them a client waits
    // through; the recovery of the previous generation gets a fresh one of its own.
    let hold: HoldWindow | undefined;
    let recoveryHold: HoldWindow | undefined;
    const fail = async (reason: string) => {
      hold?.done();
      recoveryHold?.done();
      halted = true;
      waitingForChange = true;
      const diagnostics = `${reason}. Handover stopped. See the instance update journal.`;
      deps.logError(diagnostics);
      deps.proxy?.stall({ kind: "failed", diagnostics });
      await record("failed", old.generation, diagnostics);
    };
    const checkTarget = async () => {
      if ((gate.target && gate.target !== candidate.version) || (gate.current && !await gate.current())) throw new RetryHandover("candidate version mismatch");
    };
    try {
      await checkTarget();
      if (gate.api && deps.handover?.compatible && !await deps.handover.compatible(candidate.listenPort ?? null, candidate.generation, gate.api)) {
        throw new Error("candidate does not support the Console API range");
      }
      if (changeBlocked(reason)) throw new Error("handover paused");
      await record("draining", old.generation);
      if (next !== candidate || running !== old || changeBlocked(reason)) throw new Error("candidate changed during preparation");
      await checkTarget();
      // Stop sending new connections to a generation that is sealing admission.
      deps.proxy?.hold();
      hold = holdWindow(deps, budget, old.generation);
      old.drain = { id, resolve: drained.resolve };
      old.child.send({ type: "drain", id });
      const sealed = await hold.within(bounded(drained.promise, DRAIN_WAIT_MS));
      // Before the database is released the old generation can still take the port back, so a budget overrun here ends
      // the swap instead of leaving the port waiting for it.
      if (sealed === "over") throw new HoldBudget(`the database was not released within the ${budget} ms hold budget`);
      if (!sealed || next !== candidate || running !== old || changeBlocked(reason)) throw new RetryHandover("drain failed or cancelled");
      await checkTarget();
      await record("releasing", old.generation);
      if (next !== candidate || running !== old || changeBlocked(reason)) throw new Error("handover cancelled");
    } catch (error) {
      if (!stopped && running === old && old.drain) {
        old.child.send({ type: "resume", id });
        route(old);
      }
      await stopChild(deps, candidate);
      if (stopped) return;
      if (running === old) {
        // The port is someone else's again: a budget that had not passed yet never answers for this swap.
        hold?.done();
        // A budget overrun reads as what it is in the journal, without the JavaScript error class in front of it.
        const why = error instanceof HoldBudget ? error.message : String(error);
        deps.logError(`handover cancelled: ${why}`);
        await record("cancelled", old.generation, why);
        if (gate.target && error instanceof RetryHandover) return "retry";
        return;
      }
      // Only the exit listener clears running. Recovery below can now take ownership.
    } finally {
      delete old.drain;
    }
    const result = running === old ? await release(deps, old) : "failed";
    if (stopped) return;
    if (result === "unknown") {
      await stopChild(deps, candidate);
      return fail("previous owner exit unconfirmed");
    }
    async function promote(entry: Running, failure?: string, window: HoldWindow = hold as HoldWindow) {
      const check = () => {
        if (stopped || next !== entry) throw new Error("candidate exited during handover");
      };
      check();
      // Over budget this candidate is not told to open the database: the swap hands over to the previous generation
      // instead, so the database is opened once.
      if (window.over) throw new HoldBudget(`process ${entry.generation} was not opened within the ${budget} ms hold budget`);
      entry.child.send({ type: "go" });
      const opened = await window.within(bounded(entry.opened));
      // Nothing serves yet, so the port keeps answering 503 handover: what the budget cuts here is the wait.
      if (opened === "over") throw new HoldBudget(`process ${entry.generation} did not open within the ${budget} ms hold budget`);
      if (!opened) throw new Error("candidate did not open");
      check();
      if (!failure) {
        await gate.verify?.();
        check();
        if (gate.publish && !await publish(gate, entry)) throw new Error("page publication failed");
      }
      await deps.handover?.probe(entry.listenPort ?? null, false, !!failure, entry.generation);
      check();
      await record(failure ? "restoring" : "routing", entry.generation, failure);
      check();
      route(entry);
      window.done();
      await deps.handover?.probe(entry.listenPort ?? null, true, !!failure, entry.generation);
      check();
      if (!failure) await checkTarget();
      check();
      entry.child.send({ type: "activate" });
      if (!await bounded(entry.activated)) throw new Error("candidate did not activate");
      check();
      recovered = !!failure;
      next = undefined;
      running = entry;
      deps.log(`pivot-supervisor: process ${entry.generation} activated`);
      try {
        await record(failure ? "restored" : "active", entry.generation, failure);
      } catch (error) {
        // Business is already admitted. Never tear it down on a bookkeeping failure.
        halted = true;
        deps.logError(`pivot-supervisor: further handovers stopped: ${String(error)}`);
      }
    }
    try {
      if (result !== "released") throw new Error("previous owner failed to close");
      await promote(candidate);
    } catch (error) {
      if (stopped) return;
      // Over budget the port must keep answering instead of queueing again: the recovery below can take a while.
      if (hold?.over) deps.proxy?.stall({ kind: "handover" });
      else deps.proxy?.hold();
      await stopChild(deps, candidate);
      if (stopped) return;
      deps.logError(`pivot-supervisor: ${String(error)}; starting a fresh process from the previous generation`);
      const recovery = holdWindow(deps, budget, old.generation);
      recoveryHold = recovery;
      try {
        const previous = launch("next", "swap", "recover previous generation", true);
        if (await recovery.within(bounded(previous.prepared)) !== true) throw new Error("recovery failed to prepare");
        if (deps.handover?.version && previous.version !== deps.handover.version) throw new Error("recovery version mismatch");
        await promote(previous, String(error), recovery);
      } catch (recovery) {
        await stopChild(deps, next);
        if (!stopped) await fail(`${String(error)}. Recovery failed: ${String(recovery)}`);
        return;
      }
    }
    if (!gate.requestId && gate.current && !await gate.current()) return "retry";
  }

  function bounded(result: Promise<boolean>, timeout = PREPARE_WAIT_MS): Promise<boolean> {
    return Promise.race([result, deps.delay(timeout).then(() => false)]);
  }

  // The same checks a code change passes: the new process loads whatever code is on disk now, so a change that failed
  // the gate must not ride in on a settings click. The settings file is already written either way, and the next swap
  // that passes applies it.
  async function requestedSwap(reason: string): Promise<void> {
    if (reason.startsWith("dev-v2 ")) {
      await deps.devUpdate?.(reason, async (gate, restart, extensions) => {
        const entry = running;
        const files = deps.handover;
        if (!entry?.ready || !files || changeBlocked(reason) || deferred.size || restartRequired()) throw new Error("update blocked");
        let replace = restart || recovered || !!(gate.api && files.compatible && !await files.compatible(entry.listenPort ?? null, entry.generation, gate.api));
        if (!replace && extensions) {
          const reply = await reload(entry, gate.source);
          if (reply.type !== "reload-result" || reply.outcome === "failed") throw new Error("extension reload failed");
          replace = reply.outcome === "restart";
        }
        if (replace) {
          await swap("approved dev update", gate);
          if (!running || running === entry || recovered || halted || running.version !== gate.target) throw new Error("handover incomplete");
          return { generation: running.generation, switched: true };
        }
        await files.record("preparing", entry.generation, gate);
        if (entry !== running || !await publish(gate)) throw new Error("publication failed");
        await gate.verify?.();
        await files.refresh?.(extensions, gate.source);
        await files.probe(entry.listenPort ?? null, true, false, entry.generation);
        if (entry !== running) throw new Error("generation changed");
        await files.record("active", entry.generation, gate);
        return { generation: entry.generation, switched: false };
      });
      return;
    }
    if (changeBlocked(reason)) return;
    if (deferred.size || (await deps.installOwed?.())) {
      deps.logError(`pivot-supervisor: ${reason}, but checkout changes are still held`);
      return;
    }
    const gate = await deps.gate(true, reason);
    if (!gate.ok) {
      deps.logError(`pivot-supervisor: ${reason}, but the code on disk fails the gate; the running process stays as it is\n${gate.output.trim()}`);
      return;
    }
    try {
      await swap(reason, gate);
    } finally {
      await gate.discard?.();
    }
  }

  async function reload(entry: Running, source?: string): Promise<ChildMessage> {
    const id = ++reloadId;
    const answer = new Promise<ChildMessage>((resolve) => reloads.set(id, resolve));
    entry.child.send({ type: "reload-extensions", id, ...(source && { source }) });
    const result = await Promise.race([answer, deps.delay(RELOAD_WAIT_MS).then(() => undefined)]);
    if (!result) deps.log(`pivot-supervisor: still waiting for extension reload in process ${entry.generation}`);
    // The child owns the drain and reload budgets. Its exit also settles this answer.
    const reply = result ?? await answer;
    reloads.delete(id);
    return reply;
  }

  async function apply(): Promise<void> {
    const paths = pending;
    pending = new Set();
    if (!paths.size || stopped || changeBlocked("a change arrived")) return;
    if (!deferred.size && !recovered && await deps.applied?.(paths)) return;
    for (const path of deferred) paths.add(path);
    const installOwed = (await deps.installOwed?.()) ?? false;
    const plan = planUpdate({ source: "watcher", paths, active: { installOwed }, target: {} });
    if (plan.blocks.length) {
      deferred = paths;
      if (plan.blocks.includes("supervisor") || plan.blocks.includes("protocol")) deps.log(`pivot-supervisor: its own code changed; ${SUPERVISOR_RESTART_HINT} to apply it`);
      deps.logError(`pivot-supervisor: change held (${plan.blocks.join(", ")})`);
      return;
    }
    deferred.clear();
    if (changeBlocked("a change arrived")) return;
    const gate = await deps.gate(plan.needs.includes("console"), undefined, plan.needs.includes("restart"));
    if (!gate.ok) {
      deps.logError(`pivot-supervisor: the change fails the gate; the running process stays as it is\n${gate.output.trim()}`);
      return;
    }
    const entry = running;
    const restart = recovered || plan.needs.includes("restart") || (entry?.ready && gate.api && deps.handover?.compatible &&
      !await deps.handover.compatible(entry.listenPort ?? null, entry.generation, gate.api));
    if (restart || entry === undefined || !entry.ready) {
      try {
        await swap(restart ? "the core changed" : entry === undefined ? "no process is running" : "the process is not open yet", gate);
        // If the old API kept serving, rebuild the unpublished page on the next save.
        if (entry && running === entry && gate.api && plan.needs.includes("console")) deferred = paths;
      } finally {
        await gate.discard?.();
      }
      return;
    }
    const publishInPlace = async () => {
      const files = deps.handover;
      if (gate.api) await files?.record("preparing", entry.generation, gate);
      if (!await publish(gate)) {
        if (gate.api) await files?.record("cancelled", entry.generation, gate, "page publication failed");
        return;
      }
      await files?.refresh?.(plan.needs.includes("reload"));
      if (gate.api && files) {
        await files.probe(entry.listenPort ?? null, true, false, entry.generation);
        await files.record("active", entry.generation, gate);
      }
    };
    if (!plan.needs.includes("reload")) {
      await publishInPlace();
      return;
    }
    if (changeBlocked("an extension change arrived")) return;
    const result = await reload(entry);
    if (result.type !== "reload-result") return;
    if (result.outcome === "reloaded") {
      deps.log(`pivot-supervisor: extensions reloaded in process ${entry.generation}`);
      await publishInPlace();
    } else if (result.outcome === "restart") await swap(`the extension change needs a new process (${result.detail ?? "no detail"})`, gate);
    else deps.logError(`pivot-supervisor: the extension reload failed; the previous extensions keep running (${result.detail ?? "no detail"})`);
  }

  return {
    start() {
      if (stopped || running) return;
      deps.proxy?.hold();
      launch("live", "first");
    },
    changed(path) {
      if (stopped || (classifyChange(path) === undefined && !(deferred.size && path === INSTALLED_LOCK))) return;
      // A rollback clone can notify the source watcher again after this batch has settled.
      if (deps.fileVersion) {
        const version = deps.fileVersion(path);
        if (version === undefined) observed.delete(path);
        else if (observed.get(path) === version) return;
        else observed.set(path, version);
      }
      pending.add(path);
      if (settle) return;
      settle = deps.delay(SETTLE_MS).then(() => {
        return queue(async () => {
          settle = undefined;
          await apply();
        });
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
