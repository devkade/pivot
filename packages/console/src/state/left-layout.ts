// A browser choice, validated once at the storage boundary; the phone ignores splitting without overwriting it.
export interface LeftLayout {
  readonly mode: "tabs" | "split";
  readonly top: "inbox" | "tickets";
  readonly ratio: number;
}
export const DEFAULT_LEFT_LAYOUT: LeftLayout = { mode: "tabs", top: "inbox", ratio: 0.5 };
export function leftLayout(value: unknown): LeftLayout {
  if (typeof value !== "object" || value === null) return DEFAULT_LEFT_LAYOUT;
  const v = value as Partial<LeftLayout>;
  return {
    mode: v.mode === "split" ? "split" : "tabs",
    top: v.top === "tickets" ? "tickets" : "inbox",
    ratio: typeof v.ratio === "number" && Number.isFinite(v.ratio) ? Math.max(0.2, Math.min(0.8, v.ratio)) : 0.5,
  };
}
export function readLeftLayout(raw: string | null): LeftLayout {
  try { return leftLayout(JSON.parse(raw ?? "null")); } catch { return DEFAULT_LEFT_LAYOUT; }
}
