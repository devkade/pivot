Read the list before you change or cancel anything, and read it when the person asks what is set. Say what a person can
act on: the time in their words, the next run, whether it is paused or ended and why, and the last result. Do not paste
the JSON back at them.

A schedule that is `paused` with `pauseReason: "auto"` stopped itself after repeated failures; that is worth telling them.
An `ended` schedule is not coming back, and its reason says why. A schedule with `skipped` counts skipped rounds by reason
(stale, busy, capped), and a `last` fire with `result: "refused"` names why the Ticket could not take that round: say the
reason, not the field name.

A schedule with `mayStart: true` may start Tickets when it fires; any other only wakes Main or the Ticket it targets.
