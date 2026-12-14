// Internal Console ABI. A mount owns its container and must clean up when its signal aborts.
import type { Panel, Slot } from "@pivot/extension-api/browser";

/** Only reviewed, static imports from extensions/<name>/web belong here. */
export interface WebSlot {
  readonly package: string;
  readonly version: Slot["version"];
  readonly slot: Slot["slot"];
  readonly key: string;
  mount(container: HTMLElement, context: {
    readonly snapshot: Panel;
    readonly subscribe: (listener: (next: Panel) => void) => () => void;
    readonly request: (intent: string) => Promise<boolean>;
    readonly signal: AbortSignal;
  }): () => void;
}

/** Build-time allowlist. Add the static import and its package, version and claim together. */
export const reviewed: readonly WebSlot[] = [];
