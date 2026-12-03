import { createHash } from "node:crypto";
import type { SpanAttributes, TelemetryContext } from "@earendil-works/pi-telemetry";
import type { LiveSettings } from "@pivot/core";
import type { ProcessStart } from "./supervisor-protocol.ts";

export const PROCESS_OPEN_SPAN = "pivot.process.open";
export const CONFIG_CHANGE_SPAN = "pivot.config.change";

// A short content fingerprint: two opens (or two changes) with the same text get the same value, and none of the text.
export function fingerprint(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 12);
}

/**
 * What a process runs on, serialized as it was applied (never re-read from disk): the live settings (reload.ts
 * `liveOf`) and the composed prompt layers. Only fingerprints are stored.
 */
export interface RunsOn {
  readonly settings: string;
  readonly mainPrompt: string;
  readonly executorPrompt: string;
}

function runsOnAttributes(on: RunsOn): SpanAttributes {
  return { "settings.hash": fingerprint(on.settings), "prompt.main.hash": fingerprint(on.mainPrompt), "prompt.executor.hash": fingerprint(on.executorPrompt) };
}

// Process swaps and restarts were supervisor log lines only. Each generation now records its own open: why it was
// started (absent: no supervisor runs it), its number, and fingerprints of the settings and prompts it runs on, so a
// change between two opens shows as a different hash. The swap reason is the supervisor's log wording, never a value.
// `config` is the settings file as this process parsed it at its start (serialized), the whole file and not just its
// live keys.
export async function recordProcessOpen(telemetry: TelemetryContext, start: ProcessStart | undefined, on: RunsOn & { readonly config: string }): Promise<void> {
  const attributes: SpanAttributes = {
    "config.hash": fingerprint(on.config),
    cause: start?.cause ?? "unsupervised",
    ...(start === undefined ? {} : { generation: start.generation }),
    ...(start?.reason === undefined ? {} : { reason: start.reason.slice(0, 200) }),
    ...runsOnAttributes(on),
  };
  await telemetry.startSpan({ name: PROCESS_OPEN_SPAN, attributes }, () => {});
  telemetry.metrics?.counter("pivot.process.opens", { description: "Pivot processes opened, by why they were started.", unit: "process" }).add(1, { cause: attributes.cause as string });
}

/**
 * A change the running process applied without a restart: the prompt files or the live settings. The fingerprints are
 * of what runs right after it; a settings change that also recomposes the prompts is followed by a `prompts` change.
 */
export async function recordConfigChange(telemetry: TelemetryContext, what: "prompts" | "settings", on: RunsOn): Promise<void> {
  await telemetry.startSpan({ name: CONFIG_CHANGE_SPAN, attributes: { what, ...runsOnAttributes(on) } }, () => {});
  telemetry.metrics?.counter("pivot.config.changes", { description: "Prompt or settings changes applied while running.", unit: "change" }).add(1, { what });
}

// Key order is not a change: two applies of the same settings in another key order fingerprint the same.
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === "object" && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item,
  );
}

/**
 * Records what runs after each change applied while running. Live settings are recorded where they are applied (the
 * page's Models view, the file watcher, SIGHUP all pass one apply), and an apply that changes nothing, such as the watcher
 * seeing the file a Models-view save just wrote, records nothing. Prompt layers are told apart by promptsApplied.
 */
export function createChangeRecorder(telemetry: TelemetryContext, started: { readonly live: LiveSettings; readonly prompts: { readonly main: string; readonly executor: string } }) {
  let settings = canonicalJson(started.live);
  let prompts = started.prompts;
  const record = (what: "prompts" | "settings"): Promise<void> =>
    recordConfigChange(telemetry, what, { settings, mainPrompt: prompts.main, executorPrompt: prompts.executor }).catch(() => {});
  return {
    settingsApplied(live: LiveSettings): Promise<void> {
      // A prompt apply passes the same apply: its text is a prompts change (promptsApplied), never a settings one.
      const { mainPromptSuffix: _main, executorPromptSuffix: _executor, ...rest } = live;
      const next = canonicalJson(rest);
      if (next === settings) return Promise.resolve();
      settings = next;
      return record("settings");
    },
    promptsApplied(next: { readonly main: string; readonly executor: string }): Promise<void> {
      if (next.main === prompts.main && next.executor === prompts.executor) return Promise.resolve();
      prompts = next;
      return record("prompts");
    },
  };
}
