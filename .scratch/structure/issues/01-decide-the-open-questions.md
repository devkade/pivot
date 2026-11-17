# Decide what the design left open

Status: resolved
Type: grilling

The design (`.scratch/structure/{spec.md,rationale.md,sketch.ts}`) is signed off except for four questions. Each answer
changes a ticket below, so this one comes first.

## Questions

1. **The read surface's owner.** The sketch serves reads from the host (`readOf`), and a desktop app or a second UI reads
   them as a client. Does a future surface have to *provide* reads itself (`read` as an attach point), or is every reader
   an HTTP client of the host for good?
2. **`retry_ticket`.** Does the tool stay? `StallKind` can ask for a retry without a tool existing, so the tool is a
   second way to ask for the same thing (`.scratch/slim-core/review.md` left it `ask`).
3. **The stored `"operator"` id.** Alias it at the read boundary, or rewrite it once in the core's migration?
4. **Three from the one-server pass**: is "the page recovers after one reconnect" the accepted proof that replaced the
   console's SIGKILL journey; what does `server.enabled: false` answer; should a bad server change roll back by itself?

## Done when

Each answer is one line here, and tickets 10 and 12 (and 6, if the answer changes admission) carry it.

## Answer

The owner, 2026-11-12, in Korean.

1. **Read surface**: every reader is an HTTP client of the host (`readOf`) for good. A `read` attach point opens only
   when a real reader cannot be an HTTP client; none exists today.
2. **`retry_ticket`**: the Main tool is deleted; the core's retry path (`retry.ts`, its TLA+ model) stays, kept for the
   `StallKind` slot. If an Executor switch is wanted again, `deliver` gains `executor?` rather than the tool coming back.
   The deletion is in ticket 11; the prompt pin moves in that commit.
3. **Stored `"operator"` id**: rewritten once, by the core, in ticket 03's migration (`"operator"` to `"user"`,
   `operator:home` to `user:home`). No alias read; B9 holds because the core writes it.
4. **One-server pass**: (a) the accepted proof replacing the console's SIGKILL journey (`d43c2c3`) is an e2e that
   SIGKILLs the child under open SSE streams and sees the held request answered and the page recover after one
   reconnect (ticket 10); (b) `server.enabled: false` means the supervisor does not bind the port at all, and
   `npm run status` says the server is off (ticket 06); (c) no automatic rollback of its own: the overlap swap (ticket 10)
   catches a compose or bind failure while the old generation serves, and `deploy.sh`'s gate and rollback cover the rest.

### The Watchdog, found misbuilt while answering 4(c)

The owner meant the Watchdog as the research defines it (`.re0/research/agent-systems/deepseek-super-agent/structure-analysis.md:115`):
an agent session **outside** Pivot that judges with a model. `extensions/watchdog` is an in-process timer with fixed
thresholds that dies with Pivot. Decided:

5. **Watchdog** is a separate agent session under its own LaunchAgent, outside Pivot's process. It watches resources,
   telemetry and Pivot's behaviour, files issues, recovers infrastructure and tells the person. The supervisor keeps only
   mechanical restarts (B12, no judgment); judgment after the supervisor gives up is the Watchdog's.
6. **`extensions/watchdog`** is deleted once the outside Watchdog has taken over its notices, and its detection rules
   (`detect.ts`) move into the Watchdog (ticket 14). First answered as a sensor kept inside (`health-sensor`), then
   reversed the same day: with its notices gone, the sensor's findings had one reader, the Watchdog, so keeping it
   inside protected nothing while the Watchdog was down and left two watchers.
7. The outside Watchdog is its own feature: `.scratch/watchdog/spec.md`. Only the boundary is recorded here.
8. If the Watchdog ever acts on a Ticket, it does so through a server request like any client. Whether it acts on Tickets
   at all is open in the watchdog spec, so ticket 06 adds no `stop` or `retry` request kind now.

### Names, decided while starting 02 and 09

9. **Judges**: the judgement seams are `StartJudge` and `CompletionJudge` (were `IntakeKind`, `CompletionKind`), in
   `extension-api/src/judges.ts`. The stall slot is not built; it is open in `.scratch/watchdog/spec.md`.
10. **Attach point interfaces** end in `API` (`TriggerAPI`, `ChannelAPI`, `WebhookAPI`, `ExecutorAPI`, `AgentAPI`): in
    this repository "X API" is the interface X offers its caller (`core/src/api.ts`, `extension-api`), and the acronym
    is spelled in full caps. `Kind` stays only for discriminants (`AttachPoint`, `kind: "trigger"`). What Pivot hands an
    extension (`Receive`, `*Context`, `HostServices`) keeps its names. Issues 04, 06, 07 and 08 apply the names when
    they build each interface.
11. **`hook` becomes `webhook`** for the attach point (`provides: ["webhook"]`, `/webhooks/<entryId><path>`,
    `WEBHOOK_BODY_BYTES`). "Hook" keeps one meaning, pi-durable's run hooks (`HookApi`, `afterRun`, `main-compaction`).
12. **Attach point vs. Capability vs. `ExtensionAPIs`**: an attach point is the slot (`ATTACH_POINTS`/`AttachPoint`,
    `provides`); a `*API` is the interface an extension implements at one; `ExtensionAPIs` is what an entry's `create`
    returns (one or more of the five, plus the judges, plus the transitional Watchdog key). GLOSSARY's "Capability"
    stays the domain word for what an entry can do once it fills an attach point; it names no code type. P0's first
    pass used `CAPABILITIES`/`CapabilityKind`/`Capabilities`; the owner renamed them to the three above the same day,
    so no code identifier, file or test name carries "capability".
