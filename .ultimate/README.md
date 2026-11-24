# pivot and Ultimate

What Ultimate adds to this repository. Everything here is committed, so anyone who runs `ultimate` in this folder gets
it. Nothing here changes Pivot itself.

## Settings (`settings.json`)

- **Worktree setup:** `npm ci --ignore-scripts --prefer-offline --no-audit --no-fund` runs in every fresh checkout a branch or the lander
  works in. Measured at 3.0 s on this machine, from a warm npm cache. No `.env` and no database are needed: secrets are
  Pi's own (`~/.pi/agent`), and Pivot's state lives under `PIVOT_HOME`, never in the repository.
- **Lander check:** `npm run check:changed` (typecheck, `lint`, `check:deps`, `check:stale-paths`, then the unit tests the
  merge reaches). A clean merged checkout selects every package, so in practice this runs the full unit suite, about
  20 s; it does not run the e2e suite. Merge with `npm run check` by hand when a change touches the Ticket period.

Push after landing is left off: this repository is private and `scripts/deploy.sh` deploys from a release tag, so a
push is the owner's call.

## Why the setup is that short

A worktree of this repository needs nothing but dependencies: `tsc --noEmit` over the workspaces, `node --test` with no
database, and Pi's logins read in place. `npm ci` installs the workspace links too, which is what makes `@pivot/*`
resolve inside the checkout. Verified once, by hand, in
`~/.ultimate/projects/pivot-3b29246c/worktrees/999`: install 3.0 s, `npm run check:fast` 28.8 s with 1 236 tests
passing.

Worktrees must not live under a symlinked path such as `/tmp`: `tsc` then sees `/tmp` and `/private/tmp` as two
different modules and reports branded-type errors. Ultimate's own `~/.ultimate/projects/…/worktrees/` path is fine.
