# Environments: prod, dev, lab

One Mac, three instances. Each has its own state, so none can touch another's database or Executor work ([ADR 0012](adr/0012-one-pivot-home-moves-a-whole-instance-so-prod-dev-and-lab-never-share-state.md)).

| | prod | dev | lab |
|---|---|---|---|
| Purpose | the always-on Pivot | code work, `verify-pivot` | research, benchmarks |
| Code | `~/pivot-prod`, pinned to a release tag | a worktree | a worktree |
| State | `~/.pivot/{bot,agent}` | `PIVOT_HOME=~/.pivot-dev` | `PIVOT_HOME=~/.pivot-lab` |
| Runs under | launchd (`ai.pivot.bot`) | by hand | by hand |
| Discord | its own bot | another bot, a test channel | none |
| `auth.json` | own file | symlink to prod's | symlink to prod's |

## Set up dev or lab once

```
export PIVOT_HOME=~/.pivot-dev            # or ~/.pivot-lab
mkdir -p -m 700 "$PIVOT_HOME/bot"
ln -s ~/.pivot/bot/auth.json "$PIVOT_HOME/bot/auth.json"
npm run setup -w @pivot/host -- <entryId>   # writes $PIVOT_HOME/bot/config.json
npm run check-config -w @pivot/host
npm start
```

Use a bot other than prod's in dev's config (`botId`), registered in agent-messenger. Lab's config has no messenger entry. Benchmarks under `packages/e2e/eval` build their own world and need no host. `PIVOT_HOME` must be absolute; `launchd-cli` and `deploy.sh` refuse when it is set.

## Release and deploy

1. In a dev worktree: `npm run check`, then `verify-pivot` for host, core, messenger or Executor changes.
2. Merge, then tag: `git tag v<x.y.z> && git push --tags`.
3. On the prod checkout: `scripts/deploy.sh v<x.y.z>`.

`deploy.sh` stops on any failure and goes back to the previous commit; if the service had restarted it also restores the `pivot.sqlite` backup it took (`~/.pivot/backups/<time>/`), which drops Ticket activity since the deploy.

## First time on prod

```
git clone <repo> ~/pivot-prod && cd ~/pivot-prod && git checkout <tag> && npm ci
# put config.json and auth.json (0600) in ~/.pivot/bot, then:
npm run check-config -w @pivot/host
npm run launchd -w @pivot/host -- install --yes
```

Run `launchd install` from `~/pivot-prod`: the plist points at the checkout it was installed from. If a LaunchAgent already points at a dev worktree, `uninstall --yes` first.
