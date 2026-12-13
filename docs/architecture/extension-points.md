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

### Bundled entries

Coding tools default to both roles and skills to the Executor. Each tool can be switched off separately. Messenger,
Schedule and Watchdog require configuration. For Discord, register a bot in the credential store, then run
`pnpm --filter @pivot/host run setup messenger --package @pivot/extension-messenger` and select a server and channel.
Use the entry ID shown in Settings if `messenger` is already taken.

In Settings → Extensions, choose an enabled messenger for Schedule or Watchdog and switch the entry on. A single
eligible channel is preselected. In a hand-edited file, put the channel before its consumers and set `settings.notify`
to its entry ID. The supervisor requests a new process on save. An unsupervised host applies the change at next start.
Verify that Main can call `schedule_list` and the Executor has no schedule tools. Alternate IDs append `_<id>` to each
tool name. Disable Schedule before disabling its channel. Re-enable the same entry to use its existing schedules.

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

A contract that carries markup crosses at one point only, on a catalog the core names: the page registers what each id
draws, so a new surface adds a registry and not a second renderer (`packages/extension-api/src/surface.ts`,
`packages/console/src/parts/surface.tsx`).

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

`packages/extension-api/src/surface.ts` shows the shape: a version on every message, the core's own `SurfaceLimits`
rather than numbers in the wire data, and a catalog id the renderer never fetches. The part of this a scan can hold is
already a check: `pnpm run check:deps` rule B5 refuses a platform word in the core, the extension API or the host, so a
messenger's vocabulary cannot reach a contract that way, and the console's has to be kept out by reading.

## The proof is a filler nobody ships

Two fillers prove a shape; three prove it is a contract. A test adds a third, virtual extension that fills only the
contract, needs no change in the core, and reads the same way as the two that ship. That test is the generality
evidence R-24 asks for, and the only cheap way to see that a contract is not shaped around today's implementations.

A difference in role is already held this way: it is written where it happens, with the reason the role needs it
(`docs/architecture/overview.md`). A difference between two consumers is no reason to widen a contract.
