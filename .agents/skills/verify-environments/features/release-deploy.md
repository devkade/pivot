# Install and update a release artifact

Run `node --test scripts/pivot.test.ts` (or `scripts/deploy-sandbox.sh` in this skill to retain its report). The cases run the real launcher, archive builder, activation script, pnpm, and SQLite in a temporary HOME. Git tags and release assets are local; `gh` and `launchctl` are simulated. The host config and readiness checks use fixture programs.

The tests cover published-asset discovery, install preparation and resumption, a read-only preview, version switches with the previous release retained, and a cutover from a stopped checkout without moving instance state. Assert the `current` symlink and loaded service path, not just the exit code. See [Release and deploy](../../../../docs/environments.md#release-and-deploy) for operator commands.
