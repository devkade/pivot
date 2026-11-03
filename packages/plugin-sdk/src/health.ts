export type HealthStatus = "ok" | "degraded" | "down";

// A plugin describes only its own parts; the core namespaces `key` by plugin name, so plugins cannot overwrite each other.
export interface HealthEntry {
  readonly key: string;
  readonly status: HealthStatus;
  readonly detail?: string;
  // Milliseconds since the Unix epoch of the last change.
  readonly updatedAt: number;
}
