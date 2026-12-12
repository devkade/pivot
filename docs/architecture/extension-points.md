# Extension points and contracts

A contract is what the core hands an extension at an attach point, and the attach points are one list in
`packages/extension-api/src/attach-points.ts`. A contract drawn around the one implementation in front of it is not a
contract, because the second plugin then needs the core changed to fit. These rules hold for a new attach point or
contract and for a change to one, and [REVIEW.md](../../REVIEW.md) rule R-24 asks for them on a pull request.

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
