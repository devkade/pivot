import type { LoadedEntry } from "./config.ts";

// One line per enabled entry whose package declares itself deprecated (`pivotExtension.deprecated`). The entry still
// composes and runs; the line only tells the person, in the host log and in `check-config`, what to move to. A disabled
// entry composes nothing, so it has nothing to warn about. The text is the package's own, never a settings value.
export function deprecationLines(entries: readonly LoadedEntry[]): readonly string[] {
  return entries
    .filter((entry) => entry.enabled !== false && entry.definition.deprecated !== undefined)
    .map((entry) => `extensions.${entry.entryId}: ${entry.packageName} is deprecated: ${entry.definition.deprecated}`);
}
