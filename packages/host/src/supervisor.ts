import type { ChildMessage, SupervisorMessage } from "./supervisor-protocol.ts";

// The supervisor keeps one Pivot process (main.ts) running and applies a change to the checkout while it runs:
// - a change to an extension package's code reloads the extensions inside the running process (main.ts reloadExtensions);
// - any other change to what the host runs (the core, the host, the extension API, the dependencies) swaps the process: the old one
//   closes its database, a new one opens it, and Durable's Recovery continues the work it had.
// Both wait for the gate (type check and check-config) first; a change that fails it leaves the running process as it is.
// It also restarts a process that dies, with a doubling delay, and waits for the next change after three boots in a row
// that never opened, or after a settings error (exit 78), instead of spinning.

export type ChangeKind = "extension" | "core";

// What a path (relative to the repository root, `/`-separated) changes. Undefined: nothing the host runs.
export function classifyChange(path: string): ChangeKind | undefined {
  const parts = path.split("/");
  const name = parts.at(-1) ?? "";
  if (name === "" || name.startsWith(".") || name.endsWith("~") || /\.(swp|swx|tmp)$/.test(name) || /^\d+$/.test(name)) return undefined;
  if (parts.some((part) => part === "node_modules" || part === "test" || part.startsWith("."))) return undefined;
  if (parts.length === 1) return ["package.json", "package-lock.json", "tsconfig.json"].includes(name) ? "core" : undefined;
  const [area, pkg] = parts;
  if (area === "extensions" && pkg !== undefined && parts.length > 2) return parts.length === 3 && name === "package.json" ? "core" : "extension";
  // The console and the end-to-end harness run in their own processes; the host never loads them.
  if (area === "packages" && pkg !== undefined && pkg !== "console" && pkg !== "e2e" && parts.length > 2) return "core";
  return undefined;
}

export interface ChildProcess {
  send(message: SupervisorMessage): void;
  // Signals the process; resolves nothing. `exited` settles once it is gone.
  kill(signal: NodeJS.Signals): void;
  readonly exited: Promise<{ readonly code: number | null; readonly signal: NodeJS.Signals | null }>;
  onMessage(listener: (message: ChildMessage) => void): void;
}

export interface SupervisorDeps {
  spawn(): ChildProcess;
  // Type check and offline settings check. `output` is shown when it fails.
  gate(): Promise<{ readonly ok: boolean; readonly output: string }>;
  // True while scripts/deploy.sh is switching the checkout: changes are seen but not applied.
  paused(): boolean;
  delay(ms: number): Promise<void>;
  log(line: string): void;
  logError(line: string): void;
}

// Fixed by the code, not tunables: how long a burst of saves is gathered, how long a closing process may take before it is
// killed (launchd's ExitTimeOut is 30 s), how long a reload may take, and the crash restart delays.
export const SETTLE_MS = 300;
export const STOP_GRACE_MS = 25_000;
export const RELOAD_WAIT_MS = 60_000;
const RESTART_DELAYS_MS = [1_000, 2_000, 4_000];
const FAILED_BOOTS_BEFORE_WAITING = 3;
const CONFIG_EXIT_CODE = 78;

interface Running {
  readonly child: ChildProcess;
  readonly generation: number;
  ready: boolean;
  // True once the supervisor itself asked it to stop: its exit is not a crash.
  stopping: boolean;
}

export interface Supervisor {
  start(): void;
  // A file under the repository changed (relative path).
  changed(path: string): void;
  // Stops the process and resolves once it is gone. Nothing restarts after this.
  stop(): Promise<void>;
  signal(signal: NodeJS.Signals): void;
  // Settles when the change and restart work queued so far has run; for tests.
  idle(): Promise<void>;
}

export function createSupervisor(deps: SupervisorDeps): Supervisor {
  let running: Running | undefined;
  let generation = 0;
  let failedBoots = 0;
  let stopped = false;
  let waitingForChange = false;
  let pending: { extension: boolean; core: boolean } = { extension: false, core: false };
  let settle: Promise<void> | undefined;
  let work: Promise<void> = Promise.resolve();
  let reloadId = 0;
  const reloads = new Map<number, (message: ChildMessage) => void>();

  const queue = (step: () => Promise<void>): Promise<void> => {
    work = work.then(step).catch((error: unknown) => deps.logError(`pivot-supervisor: ${error instanceof Error ? error.message : String(error)}`));
    return work;
  };

  function launch(): Running {
    generation += 1;
    const child = deps.spawn();
    const entry: Running = { child, generation, ready: false, stopping: false };
    running = entry;
    deps.log(`pivot-supervisor: started process ${entry.generation}`);
    child.onMessage((message) => {
      if (message.type === "ready") {
        if (!entry.ready) deps.log(`pivot-supervisor: process ${entry.generation} is open`);
        entry.ready = true;
        failedBoots = 0;
      } else {
        reloads.get(message.id)?.(message);
      }
    });
    void child.exited.then((exit) => exited(entry, exit));
    return entry;
  }

  function exited(entry: Running, exit: { code: number | null; signal: NodeJS.Signals | null }): void {
    if (running === entry) running = undefined;
    for (const [id, resolve] of reloads) {
      reloads.delete(id);
      resolve({ type: "reload-result", id, outcome: "restart", detail: "the process exited" });
    }
    if (entry.stopping || stopped) return;
    const how = exit.signal ? `signal ${exit.signal}` : `exit ${exit.code}`;
    if (exit.code === CONFIG_EXIT_CODE) {
      waitingForChange = true;
      deps.logError(`pivot-supervisor: process ${entry.generation} stopped on its settings (${how}); waiting for a change`);
      return;
    }
    if (!entry.ready) failedBoots += 1;
    if (failedBoots >= FAILED_BOOTS_BEFORE_WAITING) {
      waitingForChange = true;
      deps.logError(`pivot-supervisor: process ${entry.generation} ended (${how}); ${failedBoots} starts in a row never opened, waiting for a change`);
      return;
    }
    const wait = RESTART_DELAYS_MS[Math.min(failedBoots, RESTART_DELAYS_MS.length - 1)]!;
    deps.logError(`pivot-supervisor: process ${entry.generation} ended (${how}); restarting in ${wait} ms`);
    void queue(async () => {
      await deps.delay(wait);
      if (!stopped && running === undefined && !waitingForChange) launch();
    });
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
    await stopChild();
    if (stopped) return;
    waitingForChange = false;
    failedBoots = 0;
    launch();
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
    pending = { extension: false, core: false };
    if (!change.extension && !change.core) return;
    if (stopped) return;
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
      launch();
    },
    changed(path) {
      const kind = classifyChange(path);
      if (kind === undefined || stopped) return;
      pending[kind] = true;
      if (settle) return;
      settle = deps.delay(SETTLE_MS).then(() => {
        settle = undefined;
        return queue(apply);
      });
    },
    async stop() {
      stopped = true;
      await stopChild();
    },
    signal(signal) {
      running?.child.kill(signal);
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
