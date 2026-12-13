// How a person's own message reaches a turn that is already going: the settings file's `input.mode`, carried to the two
// places a person's input enters a conversation (the Main Session's relay in receive.ts, and a Ticket's delivery in
// deliver.ts), and to the Executor that receives the delivery.

/** The person's choice of how their message reaches a running turn: wait for it (`queue`), or join it (`steer`). */
export type InputMode = "queue" | "steer";

/**
 * One mode as Durable's own word for it, which is what an admission and a delivery carry. An absent mode is `queue`: the
 * settings file's default, and what Pivot did everywhere before the setting existed.
 */
export function whenBusyOf(mode: InputMode | undefined): "steer" | "followUp" {
  return mode === "steer" ? "steer" : "followUp";
}
