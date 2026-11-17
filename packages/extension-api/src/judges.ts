// The two judgement seams: a place, no implementation, no caller. 09 named these `StartJudge` and `CompletionJudge`
// (sketch.ts's `IntakeKind`/`CompletionKind`); the stall slot is not built here (see the file's bottom note).
import type { EntryId } from "./entry.ts";
import type { Evidence } from "./executor.ts";
import type { TicketSnapshot } from "./watchdog-reader.ts";
import type { Trigger } from "./trigger.ts";

export interface StartJudge {
  readonly kind: "start";
  // Deterministic and synchronous, on every unaddressed Trigger: "maybe" means ask `judge`. The cheap rule runs first.
  admit(trigger: Trigger): "no" | "maybe";
  // May call a model, only after `admit` said "maybe". `defer` leaves the Trigger unstarted, as a filtered one is today.
  judge(trigger: Trigger, context: { readonly open: readonly TicketSnapshot[]; readonly subscribed: boolean }): Promise<"start" | "drop" | "defer">;
}

// An outside object a Ticket is tied to (the glossary's Followed Thread), stored on the Ticket, written once.
export interface Binding {
  readonly entry: EntryId;
  readonly ref: string;
  readonly since: number;
}

export type CompletionVerdict =
  | { readonly kind: "open" }
  | { readonly kind: "completed"; readonly evidence: Evidence }
  | { readonly kind: "unknown"; readonly why: string };

// Called only for a Ticket whose Thread carries a Binding this entry made. It ends nothing: it answers. The core still
// performs the stop the verdict leads to.
export interface CompletionJudge {
  readonly kind: "completion";
  observe(binding: Binding): Promise<CompletionVerdict>;
}

// The stall seam (sketch.ts's `StallKind`, between `detect.ts` and the stop or retry the core already has) is not built
// here: its input moves to an outside Watchdog, and whether the Watchdog becomes a provider of it is open in
// `.scratch/watchdog/spec.md`. No composer slot exists yet either way: nothing can provide a judge until capabilities
// declare `provides` (04), so there is no second-provider-refused check to write until then.
