// The page's Input view: how a person's own message reaches a turn that is already going (`input.mode`), written where
// a start reads it — the settings file. Nothing else in the file is this panel's to edit, so a slip on the page can only
// name one of the two modes.
//
// A write goes through the one settings writer the Extensions and Models views share (settings-file.ts), and applies at
// once through the caller's `apply` (main.ts wires it to the same reconfigure a SIGHUP reload uses): the core reads the
// mode at each admission, so the next message the person sends follows it, with no restart. There is no second store: the
// choice on the page *is* `input.mode`, which every start applies.
import type { InputMode, LiveSettings } from "@pivot/core";
import { compile } from "@earendil-works/pi-schema";
import { INPUT_MODES, inputSchema, type ModelsConfig, type InputConfig } from "../config.ts";
import { liveOf } from "../reload.ts";
import { SettingsRefused, type SettingsFile } from "../settings-file.ts";

/** One row of the view: the mode the settings file holds, and whether the running Pivot took it. */
export interface InputRow {
  readonly mode: InputMode;
  // The one place the choice lives. Named so the page can say a restart reads the same value back.
  readonly source: "settings";
  readonly path: string;
  readonly inEffect: boolean;
  /** The running mode when a saved change has not taken effect. */
  readonly runningMode?: InputMode;
}

/** What writing a change took: applied at once, read by the next start, or nothing because it was already so. */
export type InputApplied = "live" | "restart" | "unchanged";

/** A refused mode write, carrying the answer its route gives: `invalid_input` or `unavailable`. */
export class InputChangeError extends Error {
  readonly code: "invalid_input" | "unavailable";
  constructor(code: "invalid_input" | "unavailable", message: string) {
    super(message);
    this.name = "InputChangeError";
    this.code = code;
  }
}

interface InputPanelDeps {
  // The settings file and its one writer, shared with the other panels so their edits never overwrite each other.
  readonly settings: SettingsFile;
  // The check a boot and `check-config` run of a settings file at `path`: throws on a file either would refuse.
  readonly validate: (path: string) => Promise<void>;
  // Applies a written choice to the running Pivot, through the same reconfigure a reload of the file uses.
  readonly apply: (live: LiveSettings) => Promise<Exclude<InputApplied, "unchanged">>;
  // What the running Pivot resolved from the file; absent before it opens, or when nothing runs.
  readonly effective?: () => LiveSettings | undefined;
}

/** The page's Input view: the default way a person's message enters a running turn. */
export interface InputPanel {
  list(): Promise<InputRow>;
  set(mode: InputMode): Promise<{ readonly row: InputRow; readonly applied: InputApplied; readonly warning?: string }>;
}

const isMode = (value: unknown): value is InputMode => typeof value === "string" && (INPUT_MODES as readonly string[]).includes(value);

/** Builds the Input view over one settings file, refusing any mode the loader's schema would refuse. */
export function createInputPanel(deps: InputPanelDeps): InputPanel {
  const file = deps.settings;
  const schema = compile(inputSchema);

  type RawRoot = { models?: ModelsConfig; input?: InputConfig; executors?: { builtin?: { maxTurns?: number } } } & Record<string, unknown>;

  // A file whose `input` does not parse is refused here rather than half-shown: nothing on this view could be trusted.
  function modeOf(root: RawRoot): InputMode {
    const input = root.input;
    if (input !== undefined && !schema.check(input)) {
      throw new InputChangeError("invalid_input", `the settings file's input does not load; fix ${file.path} by hand or run check-config`);
    }
    return input?.mode ?? "queue";
  }

  function rowOf(root: RawRoot): InputRow {
    const mode = modeOf(root);
    const running = deps.effective?.()?.inputMode;
    return { mode, source: "settings", path: file.path, inEffect: running === mode, ...(running && running !== mode ? { runningMode: running } : {}) };
  }

  async function change(mode: InputMode): Promise<{ row: InputRow; applied: InputApplied; warning?: string }> {
    if (!isMode(mode)) throw new InputChangeError("invalid_input", `mode must be one of ${INPUT_MODES.join(", ")}`);
    // Read with the text and target this write expects to find again when it publishes: an editor saving the file while
    // the candidate is checked must cost the request, not its setting.
    const { root, snapshot } = await file.readSnapshot();
    const typed = root as RawRoot;
    if (modeOf(typed) === mode) return { row: rowOf(typed), applied: "unchanged" };
    const nextRoot: RawRoot = { ...typed, input: { ...typed.input, mode } };
    await file.replace(nextRoot, deps.validate, { expected: snapshot });
    // Read after the apply below, so a row never says a choice is out of effect because the page answered first.
    const row = (): InputRow => rowOf(nextRoot);
    // The live settings a reload of the written file would apply, so a reload and this click can never disagree.
    const live = liveOf(nextRoot.models as ModelsConfig, nextRoot.executors?.builtin?.maxTurns, mode);
    try {
      const applied = await deps.apply(live);
      return { row: row(), applied };
    } catch (error) {
      // The file is written and the next start will read it; saying "not applied" would be the lie, so it is named.
      const detail = error instanceof Error ? error.message : "unknown error";
      return { row: row(), applied: "restart", warning: `saved to ${file.path}, but the running Pivot did not take it: ${detail}` };
    }
  }

  return {
    list: async () => rowOf((await file.read()) as RawRoot),
    set: (mode) =>
      file.exclusive(() => change(mode)).catch((error: unknown) => {
        if (error instanceof SettingsRefused) throw new InputChangeError("invalid_input", `the change was not written: ${error.message}`);
        throw error;
      }),
  };
}
