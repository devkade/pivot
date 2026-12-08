// What the settings sections (models and extensions) and the job list share, kept apart from the pages that mount them
// so a section imports it and not the file that imports the section.
import type { Ref } from "react";
import type { Actions } from "../state/actions/index.ts";

/** Re-reads a section from the host. */
export type Refresh = () => Promise<void>;

/** What a host hands a section: the request action and a ref the section fills with its `Refresh`. */
export interface PanelSectionProps {
  readonly api: Actions["request"];
  /** Jobs says a forced stop on the page's status line. */
  readonly announce?: Actions["announce"];
  /** Models tells Main's composer its settings changed. */
  readonly modelSaved?: Actions["modelSaved"];
  readonly ref: Ref<Refresh>;
}

/** The class names the three sections share for their lead line, notes, errors and rows. */
export const panelStyles = {
  lead: "ext-lead mt-2 mb-3 text-mute",
  note: "ext-note mx-0 mt-0 mb-3 text-ok",
  error: "ext-error mx-0 mt-0 mb-3 whitespace-pre-wrap text-error",
  row: "mb-2 flex justify-between rounded-sm border border-solid border-hair bg-paper px-3 py-2",
  name: "flex min-w-0",
  id: "truncate font-mono text-xs leading-auto text-ink",
  meta: "truncate text-xs text-mute",
  controls: "ext-controls flex shrink-0 items-center gap-2",
};
