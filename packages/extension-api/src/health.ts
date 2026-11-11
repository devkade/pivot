export type HealthStatus = "ok" | "degraded" | "down";

// An extension describes only its own parts; the core namespaces `key` by extension name, so extensions cannot overwrite each other.
export interface HealthEntry {
  readonly key: string;
  readonly status: HealthStatus;
  readonly detail?: string;
  // Milliseconds since the Unix epoch of the last change.
  readonly updatedAt: number;
}
