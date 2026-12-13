// Split out of extension.ts so trigger-api.ts and channel-api.ts can use `StartResult` without importing
// extension.ts (which imports TriggerAPI/ChannelAPI back, for the Chord-facing SurfaceExtension wrapper).

// A hot reload swaps the facet but leaves what the old version started running, and a function captured before the
// reload stays the old version (e6), so the core stops the old extension through this handle.
export interface ExtensionHandle {
  /** Source delivery is still in flight until its cursor or state commit finishes. */
  readonly pending?: boolean;
  stop(): Promise<void>;
}

export type StartResult = void | ExtensionHandle;
