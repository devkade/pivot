# Refuse unsafe deploys

`deploy.sh` stops before changing anything when its preconditions do not hold.

## Sub-features

- `refuse-dirty` local changes in the prod checkout: exit 1.
- `refuse-home` `PIVOT_HOME` set: exit 2 (deploy targets only the default instance).
- `refuse-tag` an unknown tag: exit 1, `no tag <name>`, the checkout unchanged.
- `refuse-plist` no LaunchAgent plist: exit 1, naming the install command.
- `refuse-usage` no tag argument: exit 2, printing the usage line.

## How to get to it (user POV)

Run `scripts/deploy.sh <tag>` in a state that breaks the precondition.

## Driving it with the verify-environments scripts

- **Run.** `$S/deploy-sandbox.sh refusals`. It tries each case in turn on the fixture.
- **Expect.** `RESULT  8 passed, 0 failed`; `evidence/deploy-refusals.txt` header shows `dirty=1 home=2 tag=1 plist=1 usage=2`, the usage line is in the output, the launchctl log is empty and the checkout is still `v1`.

## Gotchas

- The unknown-tag case clears the rollback trap on purpose (nothing was changed). If a refusal ever prints `rolling back`, it changed something first: report it.
