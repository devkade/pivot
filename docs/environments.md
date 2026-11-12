# Environments: prod, dev, lab

One Mac, three instances. Each has its own state, so none can touch another's database or Executor work.

| | prod | dev | lab |
|---|---|---|---|
| Purpose | the always-on Pivot | code work, `verify-pivot` | research, benchmarks |
| Code | `~/pivot-prod`, pinned to a release tag | a worktree | a worktree |
| State | `~/.pivot/{bot,agent}` | `PIVOT_HOME=~/.pivot-dev` | `PIVOT_HOME=~/.pivot-lab` |
| Runs under | launchd (`ai.pivot.bot`) | by hand | by hand |
| Discord | its own bot | another bot, a test channel | none |
| Model logins | Pi's (`~/.pi/agent`) | Pi's, shared | Pi's, shared |

Verification runs write under the **dev** home, never prod: `verify-pivot` runs in `~/.pivot-dev/verify/<run>` and `verify-environments` runs in `~/.pivot-dev/verify-env/<run>`. A run directory is evidence, not instance state; prod's `~/.pivot` gains nothing from a verification, and both skills refuse a run root inside it. Both are overridable (`PIVOT_VERIFY_ROOT`, `PIVOT_ENVCHK_ROOT`).

## Start and restart

prod and dev start differently, and each writes its logs into its own home.

| | start and restart | logs |
|---|---|---|
| prod | under launchd: `launchctl kickstart -k gui/$(id -u)/ai.pivot.bot` (installed with `npm run launchd -w @pivot/host -- install --yes`) | `~/.pivot/bot/state/logs/pivot.out.log` |
| dev | by hand: `npm run start:dev` (sets `PIVOT_HOME=$HOME/.pivot-dev`); stop with Ctrl-C or `kill -TERM <pid>` | `~/.pivot-dev/bot/state/logs/pivot.out.log` |

Ready is one `pivot: open (attempt 1)` line in that environment's own log.

## Changes apply while it runs

`npm start`, `npm run start:dev` and the LaunchAgent run the supervisor (`packages/host/src/supervisor-cli.ts`), which runs the host (`main.ts`) as its child and watches the checkout. `npm run start:direct` runs the host alone, with no watching. A saved change passes the gate first (`tsc -p tsconfig.json`, then `check-config`); a change that fails it is logged and the running process stays as it is.

| What changed | How it goes live |
|---|---|
| `extensions/<name>/` (not `test/`, not its `package.json`) | Reloaded inside the running process: the extension facets swap through Chord, then every messenger and Watchdog restarts on the new code. Main, the Harness and running Tickets keep going. A reload that adds, removes or renames a messenger or Executor extension, or that fails, is not applied in place: the first swaps the process, the second keeps the previous extensions and logs why. |
| `packages/{core,host,extension-api}/`, `extensions/<name>/package.json`, the root `package.json`, `package-lock.json`, `tsconfig.json` | The process is swapped: the old one closes (SIGTERM) and releases the database, a new one opens it, and Recovery continues the work it had. A Ticket that was running carries on in the new process. |
| `packages/console/`, `packages/e2e/`, tests, docs, `.scratch/` | Nothing. |
| `config.json` | Nothing by itself; SIGHUP to the supervisor reaches the host and applies the live keys (table below). |

The supervisor also restarts a host that dies (after 1, 2, then 4 s), and waits for the next change after three starts in a row that never opened or after a settings error (exit 78). Its lines are prefixed `pivot-supervisor:` in the same log. `scripts/deploy.sh` writes `bot/state/supervisor.paused` while it switches prod to a tag, so a half-checked-out tree is never applied; the restart at its end runs the tag as a whole, and the marker is removed on success and on rollback. Never run plain `npm start` in a dev worktree: it is prod's home, and a second host would take prod's bot session. `PIVOT_HOME` is the only difference between the two, so `npm run status -w @pivot/host` reads prod and `PIVOT_HOME=~/.pivot-dev npm run status -w @pivot/host` reads dev.

## Running a dev console beside prod

Every home's console defaults to the same port (4780), so a dev console started beside prod's needs its own: set `console.port` in that home's own `config.json` before starting it, for example `4781` in `~/.pivot-dev/bot/config.json`. A `console` block can only be added once that home's own Pivot has started at least once with code that knows the key; the root settings schema rejects an unknown top-level key, so writing `console` into a config.json an older checkout still reads would fail that Pivot's own startup.

To run the dev console always, not by hand: `PIVOT_HOME=~/.pivot-dev npm run console:launchd -- install --yes`. `console:launchd` reads the target home's own `config.json` for its `instance` and labels the LaunchAgent `ai.pivot.console.<instance>` (the default home alone keeps the fixed `ai.pivot.console` that `scripts/deploy.sh` restarts), and writes that home's own `bot/state/logs/console.{out,err}.log`. It refuses, naming the settings path, when that home has no settings file yet or its `instance` holds characters a launchd label cannot carry.

The console's page itself always names the Pivot it is attached to (`GET /api/access`'s `identity`: `instance`, `home`, `defaultHome`), with an amber accent for any home other than the default, so a dev page and a prod page are never mistaken for each other even side by side.

## Set up dev or lab once

```
export PIVOT_HOME=~/.pivot-dev            # or ~/.pivot-lab
mkdir -p -m 700 "$PIVOT_HOME/bot" "$PIVOT_HOME/agent"
npm run setup -w @pivot/host -- <entryId>   # writes $PIVOT_HOME/bot/config.json
npm run check-config -w @pivot/host
npm run start:dev                           # dev; lab: PIVOT_HOME=~/.pivot-lab npm start
```

Use a bot other than prod's in dev's config (`botId`), registered in agent-messenger. Lab's config has no messenger entry. Benchmarks under `packages/e2e/eval` build their own world and need no host. `PIVOT_HOME` must be absolute; `launchd-cli` and `deploy.sh` refuse when it is set.

## Prompts per environment

Each environment tells Main and the Executor who it is through one file per role, read once at start:

- `$PIVOT_HOME/bot/AGENTS.md`: Main's rules. The host reads it for Main.
- `$PIVOT_HOME/agent/AGENTS.md`: the Executors' rules. A Ticket's cwd is `agent/tickets/<id>`, so searching upward from there reaches this file and never `bot/`.
- `prompts.projects` in `config.json`: absolute paths of project directories whose `AGENTS.md` the Executor receives as quoted text. A settings file written before the rename says `instructions.projects` instead; it is still read, and the host warns that the key is deprecated rather than failing.

Text both roles need is written in both files. There are no `SOUL.md`, `MAIN.md` or `EXECUTOR.md`; a home that still has them does not start (exit 78) until `npm run migrate -w @pivot/host` has run.

Pivot adds a generated environment section (instance name, state and work directories, models) to both roles, so an instance always knows what it is even without files. A file over 16,000 characters stops startup (exit 78). Edits reach Main at the next restart and each new Ticket. Run `npm run prompts -w @pivot/host` to see the text each role would get, and `check-config` to list the files found. (`npm run instructions` runs the same command: the script's old name is a deprecated alias.)

## Tuning

Optional keys in `config.json`. Leave one out and the default stays. A restart applies every key below except where the last column says SIGHUP too. Counts and token sizes only; Pivot has no timing keys.

| Key | Meaning | Default | Applies |
|---|---|---|---|
| `executors.builtin.maxTurns` | Tool rounds the built-in Executor takes in one run | 120 | restart or SIGHUP |
| `executors.builtin.model` | The model the built-in Executor's Tickets run on | `models.executor` | restart |
| `executors.builtin.thinking` | Thinking level for the built-in Executor's Tickets | `models.thinkingLevel` | restart |
| `executors.builtin.skills` | `paths` to look for `SKILL.md` and `include`, the shared skills to allow | `~/.agents/skills` (nothing allowed) plus `agent/.agents/skills/` (all) | next request |
| `executors.builtin.extensions` | Durable extensions added to the built-in Executor by name | none | restart |
| `executors.builtin.images` | Downscale a large image in the Executor's `read` | true | restart |
| `executors.builtin.codemode.enabled` | The codemode experiment: a script calls the session's tools | true | restart |
| `executors.builtin.codemode.inlineBudget` | Tokens (characters / 4) the codemode section may spend listing tools for scripts; 0 lists none | 0 | restart |
| `main.codemode.enabled` | The codemode experiment for Main: a script composes Main's own tools (measured, kept off) | false | restart |
| `main.codemode.inlineBudget` | Tokens the Main codemode section may spend listing tools; 0 lists none | 0 | restart |
| `runtime.restartLimit` | Crash restarts in a row before a task ends | 5 | restart |
| `runtime.compaction.enabled` | Compact Main's context near the model window | true | restart |
| `runtime.compaction.reserveTokens` | Room kept free for the answer | 16384 | restart |
| `runtime.compaction.keepRecentTokens` | Recent context a summary keeps verbatim | 20000 | restart |
| `runtime.compaction.backgroundTokens` | Background compaction starts this far below the threshold; 0 turns it off | 32768 | restart |
| `timeZone` | IANA zone the times in text a person or a model reads are shown in (read tools, `status`, Watchdog notices); state, logs and the operator's JSON stay UTC | `UTC` | restart |
| `extensions.<messenger>.settings.catchUpMaxPerThread` | Messages one catch-up reads per channel or thread | 500 | restart |
| `server.enabled` | Serve the HTTP API and the webhook routes from the host itself. False: nothing binds a port | true | restart |
| `server.port` | Local port the host's server listens on | an ephemeral port chosen at startup | restart |
| `server.maxStreams` | Live follow streams at once; over it a follow answers 429 | 32 | restart |
| `server.maxPending` | Connections the supervisor holds on the public port while a generation swaps or restarts; past it the oldest is answered 503 | 64 | supervisor restart |
| `console.port` | Local port the console listens on | 4780 | console restart |
| `console.tailscale.enabled` | Publish the console on the operator's Tailscale tailnet over HTTPS | false | console restart |
| `console.tailscale.allow` | Tailscale logins allowed to reach the console remotely | the machine owner's own login | console restart |

## The host's own HTTP server

The host serves one HTTP surface itself (`packages/host/src/server/`): the person's API (`/api/...`, the same routes
the console's page calls) and the push slot, where every extension entry that binds the `webhook` attach point gets
its routes mounted at `/webhooks/<entryId><path>`. A request is admitted by one table (`server/admit.ts`): loopback
or an allowed tailnet login for a person's route, an Origin on top for a write, and Tailscale Funnel for push routes
alone, which the extension authenticates itself (a `public` route cannot answer 2xx without a `VerifiedSender`). A
webhook body is bounded at 1 MiB and 64 headers (`WEBHOOK_BODY_BYTES`, `WEBHOOK_MAX_HEADERS` in
`@pivot/extension-api`).

Until the console process is deleted, the host's server takes an ephemeral port by default so the console keeps
4780; set `server.port` to pin it. `server.enabled: false` means no server object is built at all, so nothing
listens, the supervisor binds no port either, and `npm run status` prints `server: off`.

Under the supervisor the public port belongs to the supervisor, not to a Pivot generation (`packages/host/src/proxy.ts`).
It copies bytes to whichever generation holds the database and holds connections while none does, so a swap costs a
request its latency instead of its connection, and `server.port` changes only take effect on a supervisor restart.
A swap overlaps: the next generation loads its settings, composes its extensions, mounts its webhook routes and binds
its own loopback port before the old one is asked to release the database, so a settings, compose or bind failure is
caught while the old generation still serves. Beyond that overlap nothing rolls back by itself; `scripts/deploy.sh`'s
gate and rollback cover a change that opens and then misbehaves.

## Remote access (the console)

The console (`@pivot/console`) is its own LaunchAgent, `ai.pivot.console`, installed and restarted separately from Pivot itself (`npm run console:launchd -- install --yes`, `uninstall`, `status`). `scripts/deploy.sh` kickstarts it after a successful Pivot deploy when its plist is present; a missing plist or a failed console restart never touches Pivot's own deploy.

## Release and deploy

1. In a dev worktree: `npm run check`, then `verify-pivot` for host, core, messenger or Executor changes.
2. Merge, then tag: `git tag v<x.y.z> && git push --tags`.
3. On the prod checkout: `scripts/deploy.sh v<x.y.z>`.

After `npm ci`, `deploy.sh` copies `bot/config.json` into the same backup directory and runs `npm run migrate -w @pivot/host -- --settings-only`, which rewrites the settings keys that moved (today `extensions` to `extensions`) and touches no state, so the release's own `check-config` reads a file it understands and a deploy never leaves the service stopped on exit 78. It is idempotent: a file already on the new keys is left as it is.

`deploy.sh` stops on any failure and goes back to the previous commit and to the settings file it copied; if the service had restarted it also restores the `pivot.sqlite` backup it took (`~/.pivot/bot/state/backups/<time>/`), which drops Ticket activity since the deploy.

## First time on prod

```
git clone <repo> ~/pivot-prod && cd ~/pivot-prod && git checkout <tag> && npm ci
# log in to the model provider with pi, put config.json in ~/.pivot/bot, then:
npm run check-config -w @pivot/host
npm run launchd -w @pivot/host -- install --yes
```

Run `launchd install` from `~/pivot-prod`: the plist points at the checkout it was installed from. If a LaunchAgent already points at a dev worktree, `uninstall --yes` first.
