// The IPC messages between the supervisor (supervisor.ts) and the Pivot process it runs (main.ts). Without a supervisor
// main.ts has no IPC channel and sends nothing.

// Child to supervisor.
export type ChildMessage =
  // Pivot opened (the first open of this process); the supervisor counts the swap or the crash restart as done.
  | { readonly type: "ready" }
  | ReloadResult;

// The answer to a reload request. `restart`: the change needs a new process (assemble.ts ReloadNeedsRestart). `failed`:
// the previous extensions keep running. `detail` is safe to log: it names no settings value.
export interface ReloadResult {
  readonly type: "reload-result";
  readonly id: number;
  readonly outcome: "reloaded" | "restart" | "failed";
  readonly detail?: string;
}

// Supervisor to child: load the extension packages' code again and restart the messengers and Watchdogs on it.
export type SupervisorMessage = { readonly type: "reload-extensions"; readonly id: number };

export function isSupervisorMessage(value: unknown): value is SupervisorMessage {
  const message = value as { type?: unknown; id?: unknown } | null;
  return typeof message === "object" && message !== null && message.type === "reload-extensions" && typeof message.id === "number";
}

export function isChildMessage(value: unknown): value is ChildMessage {
  const message = value as { type?: unknown; id?: unknown; outcome?: unknown } | null;
  if (typeof message !== "object" || message === null) return false;
  if (message.type === "ready") return true;
  return (
    message.type === "reload-result" &&
    typeof message.id === "number" &&
    (message.outcome === "reloaded" || message.outcome === "restart" || message.outcome === "failed")
  );
}
