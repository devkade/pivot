// How a person's own message reaches a turn that is already going: the settings file's `input.mode`, carried to the two
// places a person's input enters a conversation (the Main Session's relay in receive.ts, and a Ticket's delivery in
// deliver.ts), and to the Executor that receives the delivery.

/** The person's choice of how their message reaches a running turn: wait for it (`queue`), or join it (`steer`). */
export type InputMode = "queue" | "steer";

/** The two modes and the per-message `other`, in the order a surface offers them. */
export const INPUT_CHOICES = ["queue", "steer", "other"] as const satisfies readonly InputChoice[];

/**
 * One message's own pick, when the person did not take the default: `other` is the mode the setting does not use, which is
 * what the console's Option+Enter sends. It is resolved at admission against the setting as it then stands, so a page that
 * has not read the setting still means "the opposite of the default".
 */
export type InputChoice = InputMode | "other";

/** The modes `input.mode` takes, in the order the settings screen offers them. */

/** The mode one message takes: its own choice when it names a mode, else the setting's, with `other` taking the other one. */
export function modeFor(choice: InputChoice | undefined, setting: InputMode | undefined): InputMode {
  if (choice === "queue" || choice === "steer") return choice;
  const fallback: InputMode = setting ?? "queue";
  return choice === "other" ? (fallback === "steer" ? "queue" : "steer") : fallback;
}

/**
 * One mode as Durable's own word for it, which is what an admission and a delivery carry. `modeFor` resolves the choice
 * first; an absent mode here is `queue`, the settings file's default and what Pivot did before the setting existed.
 */
export function whenBusyOf(mode: InputMode | undefined): "steer" | "followUp" {
  return mode === "steer" ? "steer" : "followUp";
}
