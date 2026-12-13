import type { ChildMessage, SupervisorMessage } from "./supervisor-protocol.ts";

// Leave time for teardown before the service manager's 30 s stop deadline.
export const STOP_GRACE_MS = 25_000;

export interface ChildProcess {
  send(message: SupervisorMessage): void;
  // Signals the process; `exited` settles once it is gone.
  kill(signal: NodeJS.Signals): void;
  readonly exited: Promise<{ readonly code: number | null; readonly signal: NodeJS.Signals | null }>;
  onMessage(listener: (message: ChildMessage) => void): void;
}

export interface Running {
  readonly child: ChildProcess;
  readonly generation: number;
  ready: boolean;
  // Null when it serves nothing; undefined until it says `prepared`.
  listenPort?: number | null;
  // An intentional exit is not a crash.
  stopping: boolean;
  termination?: Promise<void>;
  // Preparation may already have resolved true when the child exits.
  readonly prepared: Promise<boolean>;
  readonly released: Promise<boolean>;
  readonly opened: Promise<boolean>;
  readonly activated: Promise<boolean>;
  version?: string;
  drain?: { id: number; resolve(value: boolean): void };
}

interface ShutdownDeps {
  delay(ms: number): Promise<void>;
  logError(line: string): void;
}

function withinGrace(deps: ShutdownDeps, done: Promise<unknown>): Promise<boolean> {
  return Promise.race([done.then(() => true), deps.delay(STOP_GRACE_MS).then(() => false)]);
}

export async function release(deps: ShutdownDeps, entry: Running): Promise<"released" | "failed" | "unknown"> {
  entry.stopping = true;
  entry.child.send({ type: "release" });
  if (!(await withinGrace(deps, entry.child.exited))) {
    deps.logError(`pivot-supervisor: process ${entry.generation} did not release the database and exit in ${STOP_GRACE_MS} ms`);
    return "unknown";
  }
  const exit = await entry.child.exited;
  return await entry.released && exit.code === 0 ? "released" : "failed";
}

export function stopChild(deps: ShutdownDeps, entry: Running | undefined, signal: "SIGTERM" | "SIGKILL" = "SIGTERM"): Promise<void> {
  if (!entry) return Promise.resolve();
  entry.termination ??= terminate(deps, entry, signal);
  return entry.termination;
}

async function terminate(deps: ShutdownDeps, entry: Running, signal: "SIGTERM" | "SIGKILL"): Promise<void> {
  entry.stopping = true;
  entry.child.kill(signal);
  if (signal === "SIGTERM") {
    if (await withinGrace(deps, entry.child.exited)) return;
    deps.logError(`pivot-supervisor: process ${entry.generation} did not close in ${STOP_GRACE_MS} ms; killing it`);
    entry.child.kill("SIGKILL");
  }
  await entry.child.exited;
}
