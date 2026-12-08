// The one runtime guard the core reuses for JSON it did not build itself. Fields stay `unknown`: callers check the
// properties they read (`typeof`, `Array.isArray`, `in`), so this proves the container, not the record.
export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
