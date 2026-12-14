// The IPC messages between the supervisor (supervisor.ts) and the Pivot process it runs (main.ts). Without a supervisor
// main.ts has no IPC channel, sends nothing and starts straight away.
//
// A swap overlaps, so a generation reports two facts rather than one: `prepared` (its settings loaded, its extensions
// composed, its webhook routes mounted and its port bound, with no database touched) and `ready` (the database open).
// Between them the supervisor asks the old generation to `release` and waits for `released`, so exactly one generation
// ever holds pivot.sqlite.

/** Identifies a disk restart whose failure must unlock the requesting panel. */
export const DISK_RESTART = "the code on disk changed since this process started";

// Child to supervisor.
export type ChildMessage =
  | { readonly type: "drained" | "drain-failed"; readonly id: number }
  | { readonly type: "activated" }
  // Everything this generation can fail at without the database is done. `listenPort` is the loopback port it bound,
  // or null when it serves nothing (`server.enabled: false`).
  | { readonly type: "prepared"; readonly listenPort: number | null; readonly generation?: number; readonly version?: string }
  // Pivot opened. Re-sent on a reopen after a failed session, so it states a fact rather than an event.
  | { readonly type: "ready"; readonly listenPort: number | null }
  // The database is closed; this generation holds nothing. The process exits right after.
  | { readonly type: "released" }
  // The settings this generation composed from were changed on purpose (the page's Extensions panel): start a new
  // generation the way a core change does. `reason` is safe to log: it names an entry id and what changed, no value.
  | { readonly type: "swap-requested"; readonly reason: string }
  | ReloadResult;

// The answer to a reload request. `restart`: the change needs a new process (assemble.ts ReloadNeedsRestart). `failed`:
// the previous extensions keep running. `detail` is safe to log: it names no settings value.
export interface ReloadResult {
  readonly type: "reload-result";
  readonly id: number;
  readonly outcome: "reloaded" | "restart" | "failed";
  readonly detail?: string;
}

// Supervisor to child.
export type SupervisorMessage =
  | { readonly type: "swap-failed" }
  | { readonly type: "drain" | "resume"; readonly id: number }
  | { readonly type: "activate" }
  // Load the extension packages' code again and restart the messengers and Watchdogs on it.
  | { readonly type: "reload-extensions"; readonly id: number; readonly source?: string }
  // Open the database and serve: sent only once the previous generation has released it.
  | { readonly type: "go" }
  // Close the database for the next generation, answer `released` and exit.
  | { readonly type: "release" };

export function isSupervisorMessage(value: unknown): value is SupervisorMessage {
  const message = value as { type?: unknown; id?: unknown } | null;
  if (typeof message !== "object" || message === null) return false;
  if (message.type === "swap-failed" || message.type === "go" || message.type === "release" || message.type === "activate") return true;
  if (message.type === "reload-extensions" && "source" in message && typeof message.source !== "string") return false;
  return (message.type === "reload-extensions" || message.type === "drain" || message.type === "resume") && typeof message.id === "number";
}

export function isChildMessage(value: unknown): value is ChildMessage {
  const message = value as { type?: unknown; id?: unknown; outcome?: unknown; listenPort?: unknown } | null;
  if (typeof message !== "object" || message === null) return false;
  if (message.type === "prepared" || message.type === "ready") return typeof message.listenPort === "number" || message.listenPort === null;
  if (message.type === "released" || message.type === "activated") return true;
  if (message.type === "drained" || message.type === "drain-failed") return typeof message.id === "number";
  if (message.type === "swap-requested") return typeof (message as { reason?: unknown }).reason === "string";
  return (
    message.type === "reload-result" &&
    typeof message.id === "number" &&
    (message.outcome === "reloaded" || message.outcome === "restart" || message.outcome === "failed")
  );
}

// Why the supervisor started a generation, handed to it in the environment (PROCESS_START_ENV) so the generation can
// record its own open with the cause. `reason` is the supervisor's own log wording for a swap (a changed file's path or
// the settings keys a person changed), never a value.
export interface ProcessStart {
  readonly generation: number;
  readonly cause: "first" | "restart" | "swap";
  readonly reason?: string;
}

export const PROCESS_START_ENV = "PIVOT_PROCESS_START";

export function processStartOf(text: string | undefined): ProcessStart | undefined {
  if (text === undefined) return undefined;
  try {
    const value = JSON.parse(text) as { generation?: unknown; cause?: unknown; reason?: unknown };
    if (typeof value.generation !== "number" || (value.cause !== "first" && value.cause !== "restart" && value.cause !== "swap")) return undefined;
    return { generation: value.generation, cause: value.cause, ...(typeof value.reason === "string" ? { reason: value.reason } : {}) };
  } catch {
    return undefined;
  }
}
