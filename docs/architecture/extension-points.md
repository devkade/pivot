# Extension points and contracts

A contract is what the core hands an extension at an attach point, and the attach points are one list in
`packages/extension-api/src/attach-points.ts`. A contract drawn around the one implementation in front of it is not a
contract, because the second plugin then needs the core changed to fit. These rules hold for a new attach point or
contract and for a change to one, and [REVIEW.md](../../REVIEW.md) rule R-24 asks for them on a pull request.

## Extension development checklist

For each new feature, first check whether existing Pi APIs and a Pivot extension can deliver it. If Core or Host must
change, explain why and specify the smallest public contract the extension needs. Keep state consistency, authorization,
transactions, deduplication and recovery in Core. Host and Supervisor own authentication, database access and process
replacement. Expose only the public operations the extension requires.

Use this checklist when adding or changing an extension. The contract rules below also apply when it needs a new attach point.

- [ ] State the job, entry IDs, attach points, Main and Executor scopes, permissions and default activation. Reuse Pi and
  Pivot APIs. Keep the implementation, state and cleanup in the extension.
- [ ] For a bundled package, add its workspace dependency to `packages/host/package.json`, refresh the lockfile and
  register it in `packages/host/src/agent-entries.ts`. Only default agent entries start without configuration. Offer
  optional packages in Settings → Extensions without importing packages supplied by the browser. Check the package
  export and prompt assets from both the development host and a fresh frozen install of the release archive.
- [ ] Give `settingsSchema` required fields, descriptions, constraints and defaults that agree with runtime behavior.
  Add enable and disable controls with an editor or setup instructions. Refer to stored credentials by ID. Keep secrets
  out of responses, errors, logs and examples. Validate the candidate through load, composition and bundle checks before
  publishing it. Show errors and when a saved change takes effect.
- [ ] Preserve configured IDs, aliases, explicit disablement, scopes, custom packages, settings and stored data. Test
  missing and invalid settings, round trips, duplicate contributions and an upgrade with existing data. Verify the
  desktop and phone views. Run the host's `entries-panel` and `bundled-entries` tests and the extension's contracts.
- [ ] Exercise startup, reload, disable and re-enable. Stop listeners and timers, release tool access, and check that a
  second start does each job once. Surface failures in health and in the relevant UI. Document activation, verification
  and any lifecycle exceptions or untested paths in the change.

### Main reply policy

The bundled `reply-policy` agent (`@pivot/reply-policy`) runs on Main by default. It has no settings, tools, storage,
listeners or Executor access. Settings → Extensions can disable or re-enable it on the next Host start. A compatible
code reload changes the wording for the next run. Main pins the callback on its first request. A recovered run
uses the installed policy if it has no pending callback in memory.

`defineReplyPolicy` passes a frozen ending (text or loop) and a count of outstanding threads. Return one line of at
most 512 characters or undefined to decline. If the entry is absent, throws or returns invalid text, Core reuses the
reply-channel instruction. Only Core chooses destinations, deduplicates follow-ups and settles the run. The policy
cannot turn a prior reminder into a new obligation. Verify with the reply-policy, reply-nudge, 140-loop-stop and
extension-reload tests.

### Bundled entries

[Device notifications](#device-notifications) use the `notifications` entry, initially off. Schedule and Watchdog keep their messenger destination in `settings.notify`.

Coding tools default to both roles and skills to the Executor. Each tool can be switched off separately. Messenger,
Schedule and Watchdog require configuration. For Discord, register a bot in the credential store, then run
`pnpm --filter @pivot/host run setup messenger --package @pivot/extension-messenger` and select a server and channel.
Use the entry ID shown in Settings if `messenger` is already taken.

In Settings → Extensions, choose an enabled messenger for Schedule or Watchdog and switch the entry on. A single
eligible channel is preselected. In a hand-edited file, put the channel before its consumers and set `settings.notify`
to its entry ID. The supervisor requests a new process on save. An unsupervised host applies the change at next start.
Verify that Main can call `schedule_list` and the Executor has no schedule tools. Alternate IDs append `_<id>` to each
tool name. Disable Schedule before disabling its channel. Re-enable the same entry to use its existing schedules.

## Inline Executor Reports

The packaged host enables `builtinExecutor.reportContract = "completion/1"`. Embedders can enable it when their built-in prompts are ready. An `executor/1` writer can still omit `Report.completion`. Supplying it opts into the same checks on both paths. Stored Reports remain readable without a migration.

For `ready`, send `completion` with `version: "completion/1"`, `kind` (`implementation`, `design`, `operations`, `research` or `investigation`), `issue`, `cause`, `decision`, `limits` and `observations`. Each observation pairs a `claim` with the `source` and literal `output`. A failed or dropped Report uses the matching kind and shows the error or stop request. State uncertainty explicitly. Shape checks can reject empty assertions but cannot prove a claim is true. A comparison in `preview` carries `before`, `after` and `mode` (`observed` for implementation or `proposed` for design). A design includes `options` with trade-offs and one recommended choice, `recommendation` and ordered `steps`. Use `body` for additional pictures and explanations. The generated blocks and submitted body share the same surface limits.

The progress tool takes `evidence` alongside its bounded lead. Supply `work` with the latest `branch`, `pullRequest`, `ci` and `merge` when these change. Questions show the Ticket title, supplied goal, up to six previous leads in this period and last reported work facts. Missing status is unknown. No repository credentials or polling are required. Treat all fields as visible to the person and keep credentials and private output out of them.

For a messenger card marked `reportRef`, Main calls `reply` with that reference and `threadKey`. The accepted transcript stays bound to that destination and has one receipt per report. The channel splits long text. Pictures use their source data or file reference in plain text, so include the observed values inline. Only supplementary files require a separate viewer.

## Recorded questions

Main asks through `ask` and an Executor through a Report. Both use the same question validation, numbering,
Interview controls and answer transition. Main's session document retains the question after closure. Transcript
entries point to that record. The reader also accepts older inline entries. A Ticket period expires, so its Report
keeps the bound questions with their original order, choices and numbers. History builds the Interview on read
and still reads saved surfaces and older plain questions. The latest Report input detects retries. Usage needs
only the blocking flag. The Inbox and `read_waiting` use Core's open records and shared seen and later marks.

Main requires the context below for new questions. A missing context returns a retry hint before any write.
Previously recorded tool calls replay by call identity. Answer and withdrawal calls need no new context.
See [asking and answering](../agents/questions.md).

## Executor question context

An `executor/1` extension can send `Report.context` with `version: "question/1"`. This is an additive payload on
`core.report`. It grants no permissions. Older callers may omit it. A contextual Report needs a short `question`
or `interview` naming the decision, including for `blocked`. Use one shared context for related questions.

- `goal` describes the intended outcome. `progress` records completed work and current status.
- `issue` identifies the step that needs a decision. `evidence` records the observation that led to it.
- `recommendation` explains the proposed action. For each choice question mark one option `recommended` and include
  a label, result, `pros` and `cons` on every option. Display-only Report suggestions keep their existing shape.

Core rejects unsupported context versions and incomplete fields before committing. Each context field allows 800
characters and needs at least eight letters or digits. Each trade-off allows 160 characters and needs at least four
letters or digits. Repeated fields and status-only placeholders can also fail validation. Correct the named field and
resubmit. Core keeps the original context on each history entry and updates the open question by text, retaining its ID.
Readers ignore an unknown context version and keep the original question. No stored records need rewriting.
`runExecutorContract` checks that a scripted decision reaches Core with the context and both trade-offs intact.

## Device notifications

In **Settings → Extensions**, switch on `notifications` (`@pivot/extension-notify`). The extension starts off because a person must choose where work activity may appear. Saving requests a new host process. Without a supervisor the change takes effect on the next start. Wait for that change before registering devices.

- **Browser** is selected when the extension is enabled. Press **이 기기 등록** on each device and grant permission. To reverse a denial, allow notifications in site settings and register again. On reopening Settings, the browser checks its subscription against the host. If registration is unconfirmed, press **이 기기 등록** to retry. Use **등록 해제** before retiring a device. Switching the extension or browser channel off preserves registrations for reactivation.
- **Mac** is off until selected. It runs on the host, even if you opened Settings on a phone. Enable notifications for the script runner in macOS System Settings and check Focus. It needs a logged-in graphical session, the host console and macOS support for the legacy `NSUserNotificationCenter`. The system `osascript` process handles activation for up to five minutes. No additional app is installed. An unavailable host or a failed delivery appears as degraded health. The OS may silence a delivered banner.

Use the console over HTTPS, or localhost on the machine running Pivot. A phone must be able to reach the same HTTPS origin to follow a link. A plain HTTP LAN address does not provide the secure context required for push. On [iOS and iPadOS 16.4 or later](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/), add the site to the Home Screen, launch it there, then register from the button. On Android use a browser with [Push API](https://developer.mozilla.org/en-US/docs/Web/API/Push_API) support such as Chrome or Firefox. Private browsing, OS restrictions, or a browser without service workers, PushManager and Notifications can prevent registration. Supported push services are Google FCM, Mozilla, Apple and Windows. Internet access to the push service is required even for a private console. Register again after browser storage is cleared or a subscription expires.

### Choose events

Questions (including interviews), blocked work, ready Reports and failed or faulted work are on. One blocked question produces one banner. Questions open the Ticket where you can answer. Ready and failed Reports open the specific Report. A fault without a Report opens the Ticket. The banner names the event and, when available, the short Ticket number. A separate line suggests an action without exposing the question or Report text. Optional events without a Ticket open Main.

Schedule deliveries, applicable updates and memory warnings start off. Schedule's `settings.notify` still names the messenger home thread. Device alerts observe successful deliveries and never create a Schedule or send a message. Update notices use the host update panel, so enable `update.check` for them. Once per minute the optional monitor checks for a new update target or host physical memory usage at or above `memoryPercent` (default 90, includes cache). Memory must fall below the threshold to rearm. `quiet` takes `HH:mm-HH:mm` in the instance time zone, for example `22:00-07:00`. The end is exclusive. Empty or equal times disable silence. Suppressed events are skipped.

### Operations and verification

The single enabled entry uses `trigger` for its listener lifetime and entry store, and a door-only `webhook` for same-origin device enrollment. It adds no Main or Executor tools. It needs outbound HTTPS for Web Push, and permission to run the system script runner for Mac. The entry's private VAPID key and subscriptions stay in the host database. Protect database backups as credentials. Only the application public key is returned for enrollment. Expired subscriptions (404 or 410) are removed.

Activity v1 is a live feed of committed facts. Unknown versions and kinds are ignored. A persistent claim per event precedes delivery. A crash or delivery failure can lose an alert. No retry or history backfill occurs. Core suppresses repeated Report and fault commits. For live redelivery the extension keeps the last 128 event hashes per hash prefix (64 buckets) and 128 update targets separately. An older replay outside that window can alert again. Claims stay below a quarter of the entry store. Registrations may use half, and no delivery records are written without a destination. Stopping detaches the listener, cancels the monitor and stops desktop handlers. Pushes already accepted by a service may still arrive for up to five minutes.

To verify, register a browser, close the tab, and have a Ticket ask a question. Open its banner, answer and open the ready banner to check the Report. Confirm one per enabled destination, no repeats after a host reopen, and no new deliveries after disabling. Check Health if a send fails. Verify on a physical phone separately from a desktop viewport check.

## Live contributions (experimental)

Core defines these contracts in `@pivot/extension-api`. This stage provides declarations and pure checks only.
Host, Core and Console do not activate contributions yet. The existing `ATTACH_POINTS` still drives configuration
and implicit selection. No entry gains a tool, role, route, listener or permission by declaring a version.

`PivotExtensionDefinition.contracts` can name `trigger/1`, `channel/1`, `webhook/1`, `executor/1` and `agent/1`
under the matching point keys. Omission preserves their current calls, limits and payloads. Judges and watchdog
stay outside selection. A `create` result with `view` requires `contracts: { view: "view/1" }` and Host approval.
Only `view` joins the original five when Host supports it. The four other live message versions below negotiate
independently and never belong in `provides`. The definition helper throws `TypeError` on unknown declarations.

Composition must intersect enabled entries, explicit selections, declared versions, implementations, roles and
Host permissions. Reject unknown required versions, missing implementations, duplicates and broken references
before publication with `ConfigError("invalid", …)`. Identify the key and conflicting entries without settings.
Check singleton and judge ownership, role/kind/name, complete webhook paths, global catalog IDs and the keys
below across the assembled set. Load order never decides a winner. Disabled entries retain setup guidance only.

| Boundary | Meaning and ownership | Rejection or fallback |
| --- | --- | --- |
| `view/1` | `ViewAPI` declares catalogs and optional panels and slots. A `SemanticView` names a catalog, one root and ordered children or leaf text. A term has a unique local key, role, optional level and, on a leveled prose term, optional aliases: other-language words of the same meaning that marker prose may also write. Prose also reads a leveled word any language writes (`{{level: word}}`); a word with a plain label (`{{level: word|plain}}`) shows `plain` when no catalog draws its level. | Reserve all `SURFACE_CATALOGS` IDs, including board. Never fetch IDs. Unknown fields, terms, roles, levels, missing references, cycles, shared or unreachable nodes invalidate the whole tree. A word two terms share renders as plain text. Use trusted fallback text or the original message and report the reason in Health. |
| `panel/1` | One key per entry. Host selects a permitted `inputKind`, copies public scalar facts and pins them and the synchronous projection for the read. It supplies entry, key and revision and checks the result and every proposed target. | Unknown panel keys get 404. Invalid reads use a trusted summary or built-in view, with no actions. A failed policy cannot authorize a fallback action. |
| `settings/1` | Host projects unique, explicitly editable schema fields, values and application state. Use stored references for secrets. Unsupported fields need setup guidance. | Reject stale revisions, unknown fields, invalid types, ranges or choices. Preserve private settings, check scope and references, validate the complete candidate before saving. Missing required values can appear during setup. |
| `intent/1` | Only Host binds `(entry,id)` to a handler and issues `targetRef` for one person, action, target and generation. A proposal carries no approval. | Reject duplicate handlers at composition. Reject unknown, stale, oversized or unauthorized requests before execution. Recheck authentication, Origin, consent and operation-specific rules. Reuse prior status for identical person/request ID retries, reject changed content and reconcile uncertain outcomes before retry. |
| `slot/1` | Each entry references its own panel. Status claims are unique by `(slot,entry,key)`. One settings claim per entry. Console owns placement and accessibility. | Reject duplicate or dangling claims. Without a compatible reviewed bundle, retain built-in status and setup. Never load code from a supplied URL. |

Use `isViewAPI` for one server declaration. Import `contributionChecks` from `@pivot/extension-api/browser` for
plain JSON on either side. Pass trusted `SURFACE_LIMITS` and `BOUNDS.id/text/body` from the caller. Apply the
limits again after combining contributions. A read allows 64 KiB of UTF-8 JSON, 128 components per list
(and 128 terms across catalogs), depth 8 counting the root and 2,000 JSON values including containers.
IDs allow 200 characters, text 100,000 and request bodies 104,096 bytes. Enforce raw request size before parsing.
Reject excess without truncation. Check catalogs before views and panels, and pass a validated current panel or
settings snapshot to the corresponding write guard. These checks cover shape and references. Host owns authority.
A projection receives no service object, database, Runtime, command runner or router. In-process JS still requires review.

Pin a compatible snapshot per call through completion. Drain listeners and outstanding work before disposal or
incompatible replacement. Keep the previous generation on candidate failure and publish compatible UI last.
Live trees, callbacks and references expire with their generation. Keep `stateVersion` and stored A2UI `1.0`
report and interview documents independent. Stop writes on unreadable stored versions.

Run `node --test packages/extension-api/test/contributions.test.ts` for update candidates, device notification
status and a hypothetical board queue using the same vocabulary and checks. These fixtures exercise the contract
before any integration with the running entries.

## Written for the job, never for its first consumer

Name a contract for the work it carries (a view, a trigger, a channel, a prompt section) and give it the shape several
different things could fill. No consumer authors it: the console and a messenger both read a report, and neither shapes
what an extension declares about one. The first implementation is evidence that a shape can carry the work, never the
template for the shape.

A contract with exactly one possible filler is a setting. Write it where the feature is, as a value the core owns, and
spend neither a version nor a compatibility story on it.

## Meaning in the contract, presentation in the renderer

The extension states what it means, and the core's renderer decides how that looks. A view declares a role and a level;
it carries no name from the console's own implementation (a component, a class, a token), no tone and no icon. A channel
declares the message it wants carried; it names no platform's formatting.

A contract that carries markup crosses at one point only, on a catalog the core names: `@pivot/a2ui` owns Pivot's two
A2UI v1.0 catalogs — the components and their props, as strict Zod schemas the official library validates with — and the
page implements those same components for the official React renderer (`packages/console/src/parts/report-surface.tsx`,
`interview.tsx`, drawn by `parts/a2ui.tsx`). The core reads a stored surface through that one gate and the page draws
what it served, so a new surface adds a catalog, not a second renderer.

The test is a substitution. Swap the consumer (the console for a plain-text renderer, one platform for another) and the
extension's declaration changes in no line while the core's other side gains no field. A name from one consumer's
implementation sitting in a shared contract is the substitution that cannot be made without a break.

## What a contract says out loud

Silence in a contract is the next bug, so these four are written at the attach point itself.

- **A version**, with what the core does with one it does not know: a stated fallback, never a crash and never undefined
  behaviour. A bump is a new value the older side still handles, not an edit to the one already shipped. What it does
  not recognise (a component id, a field, a value) gets the same stated fallback, never a half-drawn result.
- **Two lifetimes, kept apart.** What is stored and read back after a release is versioned and migrated. What only
  travels in a live message is stored not at all. One envelope holding both makes every consumer depend on a syntax the
  stored record has to outlive.
- **A collision**, refused where entries are composed and with the config error named. Two extensions claiming one key,
  name or slot is a settings mistake a person fixes, never a load order that decides for them.
- **A limit**, taken from the one the core already has (a text length, a count, a size) rather than a second number
  invented beside the new attach point.

`packages/extension-api/src/surface.ts` shows the shape: the reserved catalog ids the renderer never fetches and the
core's own `SurfaceLimits` rather than numbers in the wire data; the messages a stored surface is written with are the
official A2UI v1.0 ones `@pivot/a2ui` names (`packages/a2ui/src/wire.ts`). The part of this a scan can hold is
already a check: `pnpm run check:deps` rule B5 refuses a platform word in the core, the extension API or the host, so a
messenger's vocabulary cannot reach a contract that way, and the console's has to be kept out by reading.

## The proof is a filler nobody ships

Two fillers prove a shape; three prove it is a contract. A test adds a third, virtual extension that fills only the
contract, needs no change in the core, and reads the same way as the two that ship. That test is the generality
evidence R-24 asks for, and the only cheap way to see that a contract is not shaped around today's implementations.

A difference in role is already held this way: it is written where it happens, with the reason the role needs it
(`docs/architecture/overview.md`). A difference between two consumers is no reason to widen a contract.
