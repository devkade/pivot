# Console: what the first version leaves out

Status: needs-triage
Type: task

- **Thinking and full arguments.** `packages/core/src/entries.ts` drops thinking blocks and cuts tool arguments at 400 characters. Only the operator reads these entries today (no model does), so a `thinking` kind and a size setting change no model input.
- **Ticket period changes** (start, report, stop, resume) are not entries; the console infers them from the Ticket list.
- **Telemetry timeline.** Spans in `telemetry.sqlite` (`pivot.route` to `pivot.ticket`) per Ticket, read from a snapshot like `status` does.
- **A sent message shows only when Main takes it.** While Main is busy the page shows nothing for the message; show it as pending until its trigger entry arrives.
- **Delivery from a Ticket view was measured once.** Main delivered to a Ticket that was not its candidate on the one try in the verify run; repeat it before relying on it, and if it misses, make `[re: ticket <id>]` a reference candidate in the core. Not closed by `issues/05`: a Ticket view's composer now defaults to `/api/deliver`, straight into that Ticket's Executor, which sidesteps this path for the common case, but the Main-routed path stays as unmeasured as before for an operator who switches the target chip to Main.
- Overlaps `cli/04` (read commands over the socket): the console already serves the same reads to a browser.
