export interface Timing {
  readonly beat: number;
  readonly missed: number;
  readonly lease: number;
}

// Lab defaults only. Measure elapsed silence, including delayed timers, rather than counting callbacks.
export const timing: Timing = { beat: 250, missed: 4, lease: 6000 };

export function linkState(silence: number, limits: Timing) {
  if (silence >= limits.lease) return "expired";
  if (silence >= limits.missed * limits.beat) return "suspect";
  return "healthy";
}

export function commandError(value: unknown, assignment: string): string | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "invalid";
  const input = value as Record<string, unknown>;
  if (input.version !== 1 || input.assignment !== assignment) return "incompatible";
  const prompt = input.kind === "start" || input.kind === "deliver";
  if (!prompt && input.kind !== "beat" && input.kind !== "stop") return "invalid";
  const allowed = new Set(["kind", "assignment", "version", ...(prompt ? ["text", "key"] : [])]);
  if (Object.keys(input).some(key => !allowed.has(key))) return "invalid";
  if (!prompt) return;
  if (typeof input.key !== "string" || !input.key.trim() || input.key.length > 256) return "invalid";
  if (typeof input.text !== "string" || !input.text.trim() || input.text.trimStart().startsWith("/")) return "invalid";
}
