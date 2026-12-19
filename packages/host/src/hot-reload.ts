import { realpathSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import type { Models } from "@earendil-works/pi-ai";
import type { LiveSettings } from "@pivot/core";
import { readValidatedRoot, type PromptSource } from "./config.ts";
import { observeFiles, type Observer, type WatchFactory, WatchRegistrationError } from "./observe.ts";
import { executorPromptFileOf, mainPromptFileOf } from "./paths.ts";
import { loadPromptsFromConfig, type LoadedPrompts } from "./prompts.ts";
import { applyLive, liveLine, type LiveReload } from "./reload.ts";

// What a person edits while Pivot runs: the prompt files of each role and of each project, and the settings file.
// Both are followed in this process, because this is where the live settings are applied (reload.ts) and where the
// supervisor is asked for a new process. Nothing here reads a file itself: the prompt loader and the settings loader
// are the boundary that validates, and this only decides what to do with what they returned.
//
// A prompt edit is applied in place: Main's instructions are rewritten at once, and the Executors' text reaches every
// Assignment that starts after it, never a running Executor conversation. A settings edit applies the live keys the
// way SIGHUP does; a key only a new process applies is handed to `restartNeeded`.

interface HotReloadInput {
  readonly configPath: string;
  readonly standby?: boolean;
  readonly botDir: string;
  readonly agentDir: string;
  // The parsed settings file this process started from: a reload names the keys that differ from it.
  readonly startedRoot: Readonly<Record<string, unknown>>;
  // The running host's model registry; a reload refuses a model it does not know.
  readonly models: Models;
  // What this process started with, so the first change is compared against the text and the files it is running on.
  readonly prompts: LoadedPrompts;
  readonly promptSource: PromptSource;
  // The live settings this process started with (reload.ts liveOf), so a save that changes none of them is quiet.
  readonly startedLive: LiveSettings;
  readonly reconfigure: (live: LiveSettings) => Promise<void>;
  // Settings keys that changed and that only a new process applies, in the order the loader found them.
  readonly restartNeeded: (keys: readonly string[]) => void;
  readonly log: (line: string) => void;
  // Told after a change was applied, with the prompt layers now running; for the telemetry record of the change.
  readonly applied?: (what: "prompts" | "settings", now: { readonly prompts: LoadedPrompts; readonly live: string }) => void;
  // The observers' settle and retry waits; main.ts leaves it out and gets real timers.
  readonly delay?: (ms: number) => Promise<void>;
  // The directory watches both observers register; a test hands over its own so it reports the saves itself.
  readonly watch?: WatchFactory;
}

export interface HotReload {
  // A standby can apply settings only after it takes ownership.
  activate(): void;
  // Settles once the loads queued so far have run; for tests.
  idle(): Promise<void>;
  close(mode?: "exiting"): Promise<void>;
}

function promptPaths(input: Pick<HotReloadInput, "botDir" | "agentDir">): readonly string[] {
  return [mainPromptFileOf(input.botDir), executorPromptFileOf(input.agentDir)];
}

// Names the files whose size changed, never their content. A file edited without changing its length is named by the
// fallback, because a character count is all this knows about a file.
function describeFiles(before: LoadedPrompts, after: LoadedPrompts): string {
  const sizes = new Map(before.files.map((file) => [file.path, file.chars]));
  const changed = after.files.filter((file) => sizes.get(file.path) !== file.chars).map((file) => `${file.path} (${file.chars} chars)`);
  const gone = before.files.filter((file) => !after.files.some((other) => other.path === file.path)).map((file) => `${file.path} (gone)`);
  const named = [...changed, ...gone];
  return named.length > 0 ? named.join(", ") : after.files.map((file) => `${file.path} (${file.chars} chars)`).join(", ") || "no file";
}

function reloadError(error: unknown, rejection: string): string {
  if (error instanceof WatchRegistrationError) return `pivot: ${error.message}`;
  return `pivot: ${rejection}: ${error instanceof Error ? error.message : "unknown error"}`;
}

function configWatchPaths(path: string): readonly string[] {
  // The writer replaces the target, but the configured link can itself be replaced to name a new target.
  try {
    const target = realpathSync(path);
    return target === path ? [path] : [path, target];
  } catch {
    // Keep watching the configured name while the file is missing or cannot be resolved.
    return [path];
  }
}

export function startHotReload(input: HotReloadInput): HotReload {
  const delay = input.delay ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref?.()));
  let prompts = input.prompts;
  let source = input.promptSource;
  // What the live settings were last applied as: a save that changes none of them applies the same values and says
  // nothing, so touching the settings file is quiet.
  let applied = JSON.stringify(input.startedLive);

  const promptsObserver: Observer = observeFiles<LoadedPrompts>({
    paths: () => promptPaths(input),
    load: () => loadPromptsFromConfig(source, { botDir: input.botDir, agentDir: input.agentDir }),
    apply: async (next) => {
      if (next.main === prompts.main && next.executor === prompts.executor) return;
      const what = describeFiles(prompts, next);
      // Recorded only once the core took it, so a reconfigure that throws leaves the change to the next load.
      await input.reconfigure({ mainPromptSuffix: next.main, executorPromptSuffix: next.executor });
      prompts = next; input.applied?.("prompts", { prompts, live: applied });
      input.log(`pivot: prompt files changed: ${what}; Main carries them from its next turn, an Executor from its next Assignment`);
    },
    // An unreadable file or one over the cap: this process keeps the text it is running on.
    onError: (error) =>
      input.log(reloadError(error, "the prompt files were rejected, the previous text stays")),
    delay,
    watch: input.watch,
  });

  let phase: "standby" | "initial" | "running" = input.standby ? "standby" : "initial";
  const configObserver: Observer = observeFiles<LiveReload | undefined>({
    paths: () => configWatchPaths(input.configPath),
    // applyLive validates and applies in one step, so a load that returns has already moved the live settings; a load
    // that throws changed nothing, which is what the retry and the keep-the-last-valid-state rule need.
    load: async () => {
      if (phase === "standby") return;
      // Avoid reconfiguring the host or checking credentials again for an unchanged startup snapshot.
      if (phase === "initial") {
        const current = await readValidatedRoot(input.configPath);
        phase = "running";
        if (isDeepStrictEqual(current, input.startedRoot)) return;
      }
      return applyLive({ path: input.configPath, startedRoot: input.startedRoot, models: input.models, apply: input.reconfigure, log: input.log });
    },
    apply: (next) => {
      if (!next) return;
      const live = JSON.stringify(next.live);
      if (live !== applied) {
        applied = live; input.applied?.("settings", { prompts, live });
        input.log(liveLine(next.live));
      }
      // The prompt layers name the models and quote each project's AGENTS.md, so a settings change recomposes them and
      // moves the watch to the files the file now names.
      if (JSON.stringify(next.promptSource) !== JSON.stringify(source)) {
        source = next.promptSource;
        promptsObserver.reload();
      }
      if (next.restartKeys.length > 0) input.restartNeeded(next.restartKeys);
    },
    onError: (error) => input.log(reloadError(error, "reload rejected, nothing changed")),
    delay,
    watch: input.watch,
  });

  // Cover saves between the startup read and watch registration, including a long standby.
  if (phase === "initial") configObserver.reload();
  return {
    activate() {
      if (phase !== "standby") return;
      phase = "initial";
      configObserver.reload();
    },
    async idle() {
      // The settings observer can queue a prompt load, so the prompts settle last.
      await configObserver.idle();
      await promptsObserver.idle();
      await configObserver.idle();
    },
    async close(mode) {
      await Promise.all([configObserver.close(mode), promptsObserver.close(mode)]);
    },
  };
}
