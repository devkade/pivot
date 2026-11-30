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
| `packages/e2e/`, tests, docs, `.scratch/` | Nothing. |
| `$PIVOT_HOME/bot/AGENTS.md`, `$PIVOT_HOME/agent/AGENTS.md`, a `prompts.projects` dir's `AGENTS.md` | Reloaded and reconfigured: Main gets the new prompt from its next request, an Executor whose Assignment starts after the change gets the new suffix, and a running Executor conversation keeps the one it started with. |
| `config.json`, a live key (table below, `automatic`) | Applied like SIGHUP: the live keys load into the running process, no restart needed. |
| `config.json`, a restart-only key (table below, `automatic swap`) | The process is swapped, the same as a core change. |
| `config.json`, a key only the supervisor reads (table below, `supervisor restart`) | Not applied: the host logs that a supervisor restart is needed, naming the keys (see below). |

Skills apply per request; nothing hot-reloads them separately.

The supervisor also restarts a host that dies (after 1, 2, then 4 s), and waits for the next change after three starts in a row that never opened or after a settings error (exit 78). Its lines are prefixed `pivot-supervisor:` in the same log.

A change to the supervisor's own code (`packages/host/src/supervisor-cli.ts`, `supervisor.ts`, `supervisor-protocol.ts`, `proxy.ts`, `tailnet.ts`, `paths.ts`, `log-stamp.ts`) still swaps the child process, same as any other core change, but the supervisor itself keeps running the code it started with: it logs `its own code changed; restart the supervisor (launchctl kickstart -k, or Ctrl-C and npm run start:dev) to apply it`, once per batch of saves. The same swap also checks the settings only the supervisor reads (`server.tailscale.*`, `server.port`, `server.maxPending`); when one of those differs from what the supervisor started with, it logs the changed keys and that only a supervisor restart applies them, for example `server.port changed; only a supervisor restart applies it`. `scripts/deploy.sh` writes `bot/state/supervisor.paused` while it switches prod to a tag, so a half-checked-out tree is never applied; the restart at its end runs the tag as a whole, and the marker is removed on success and on rollback. Never run plain `npm start` in a dev worktree: it is prod's home, and a second host would take prod's bot session. `PIVOT_HOME` is the only difference between the two, so `npm run status -w @pivot/host` reads prod and `PIVOT_HOME=~/.pivot-dev npm run status -w @pivot/host` reads dev.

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

Pivot adds a generated environment section (instance name, state and work directories, models, and the display zone when it is not UTC) to both roles, so an instance always knows what it is even without files. A file over 16,000 characters stops startup (exit 78). Edits reach Main from its next request and an Executor from its next Assignment; a running Executor conversation keeps the prompt it started with. Run `npm run prompts -w @pivot/host` to see the text each role would get, and `check-config` to list the files found. (`npm run instructions` runs the same command: the script's old name is a deprecated alias.)

## Tuning

Optional keys in `config.json`. Leave one out and the default stays. Every key below applies on its own: `automatic` loads it into the running process with no restart, `automatic swap` swaps the process for it the same as any other core change, and `supervisor restart` needs the supervisor itself restarted by hand (see Changes apply while it runs). Counts and token sizes only; Pivot has no timing keys.

| Key | Meaning | Default | Applies |
|---|---|---|---|
| `executors.builtin.maxTurns` | Tool rounds the built-in Executor takes in one run. A run cut off at the cap is continued for up to three more runs and then ends with a `failed` Report, so one Ticket can take four times this many rounds | 120 | automatic |
| `executors.builtin.model` | The model the built-in Executor's Tickets run on | `models.executor` | automatic swap |
| `executors.builtin.thinking` | Thinking level for the built-in Executor's Tickets | `models.thinkingLevel` | automatic swap |
| `executors.builtin.skills` | `paths` to look for `SKILL.md` and `include`, the shared skills to allow | `~/.agents/skills` (nothing allowed) plus `agent/.agents/skills/` (all) | next request |
| `executors.builtin.extensions` | Durable extensions added to the built-in Executor by name | none | automatic swap |
| `executors.builtin.images` | Downscale a large image in the Executor's `read` | true | automatic swap |
| `executors.builtin.codemode.enabled` | The codemode experiment: a script calls the session's tools | true | automatic swap |
| `executors.builtin.codemode.inlineBudget` | Tokens (characters / 4) the codemode section may spend listing tools for scripts; 0 lists none | 0 | automatic swap |
| `main.codemode.enabled` | The codemode experiment for Main: a script composes Main's own tools (measured, kept off) | false | automatic swap |
| `main.codemode.inlineBudget` | Tokens the Main codemode section may spend listing tools; 0 lists none | 0 | automatic swap |
| `runtime.restartLimit` | Crash restarts in a row before a task ends | 5 | automatic swap |
| `runtime.compaction.enabled` | Compact Main's context near the model window | true | automatic swap |
| `runtime.compaction.reserveTokens` | Room kept free for the answer | 16384 | automatic swap |
| `runtime.compaction.keepRecentTokens` | Recent context a summary keeps verbatim | 20000 | automatic swap |
| `runtime.compaction.backgroundTokens` | Background compaction starts this far below the threshold; 0 turns it off | 32768 | automatic swap |
| `timeZone` | IANA zone the times in text a person or a model reads are shown in (read tools, `status`, Watchdog notices); state and the person's JSON stay UTC. Log lines (`pivot.out.log`, `pivot.err.log`) are stamped on the machine's own zone with its offset, whatever this says | the machine's zone (`UTC` when the OS names none) | automatic swap |
| `extensions.<messenger>.settings.catchUpMaxPerThread` | Messages one catch-up reads per channel or thread | 500 | automatic swap |
| `extensions.tool-bash.settings.mainCommandSeconds` | Seconds one shell command may hold Main; one still running then keeps running as a background shell job and moves to a ticket of its own (a longer explicit timeout is refused); Executors are not limited; 0 leaves Main on the plain tool | 30 | automatic swap |
| `server.enabled` | Serve the HTTP API and the webhook routes from the host itself. False: nothing binds a port | true | automatic swap |
| `server.port` | Local port the host's server listens on | an ephemeral port chosen at startup, or 4780 when `server.tailscale.enabled` is true | supervisor restart |
| `server.tailscale.enabled` | Publish the server on this machine's tailnet over Tailscale Serve (HTTPS, tailnet only, never Funnel) | false | supervisor restart |
| `server.tailscale.allow` | Tailscale logins that may reach Pivot from the tailnet | the machine owner's login | supervisor restart |
| `server.maxStreams` | Live follow streams at once; over it a follow answers 429 | 32 | automatic swap |
| `server.maxPending` | Connections the supervisor holds on the public port while a generation swaps or restarts; past it the oldest is answered 503 | 64 | supervisor restart |

## The host's own HTTP server

The host serves everything over one HTTP surface itself (`packages/host/src/server/`): the page (`server.staticDir`,
the files `packages/host/src/server/static/` moved from the deleted `@pivot/console`), the person's API (`/api/...`)
and the push slot, where every extension entry that binds the `webhook` attach point gets its routes mounted at
`/webhooks/<entryId><path>`. A request is admitted by one table (`server/admit.ts`): loopback or an allowed tailnet
login for a person's route, an Origin on top for a write, and Tailscale Funnel for push routes alone, which the
extension authenticates itself (a `public` route cannot answer 2xx without a `VerifiedSender`). A webhook body is
bounded at 1 MiB and 64 headers (`WEBHOOK_BODY_BYTES`, `WEBHOOK_MAX_HEADERS` in `@pivot/extension-api`).

`server.port` is absent by default, which takes an ephemeral port so two Pivots on one machine never collide; pin it
to reach the same port every restart. `server.enabled: false` means no server object is built at all, so nothing
listens, the supervisor binds no port either, and `npm run status` prints `server: off`.

Under the supervisor the public port belongs to the supervisor, not to a Pivot generation (`packages/host/src/proxy.ts`).
It copies bytes to whichever generation holds the database and holds connections while none does, so a swap costs a
request its latency instead of its connection, and `server.port` changes only take effect on a supervisor restart.
A swap overlaps: the next generation loads its settings, composes its extensions, mounts its webhook routes and binds
its own loopback port before the old one is asked to release the database, so a settings, compose or bind failure is
caught while the old generation still serves. Beyond that overlap nothing rolls back by itself; `scripts/deploy.sh`'s
gate and rollback cover a change that opens and then misbehaves.

## Remote access

The console process, its own LaunchAgent and the old Unix socket it talked to are gone (structure 11): one
process serves the page, the API and the webhook routes on one port. `server.tailscale.enabled: true` publishes that
one port on this machine's tailnet, which is how a phone reaches Pivot.

The supervisor owns the mapping (`packages/host/src/supervisor-cli.ts`, `tailnet.ts`), because its proxy holds the
public port for the supervisor's whole life: once the proxy binds, `tailscale serve --bg --yes --https=<port>
http://127.0.0.1:<port>` maps `https://<dns>:<port>` onto it, and the supervisor removes that mapping when it stops,
only while Serve still points at us. A mapping it did not create (a foreign target, Funnel, a raw TCP port, more than
one handler) is never replaced or removed; the start logs the conflict and Pivot keeps serving on loopback. So does
every other failure (Tailscale not installed, not running, no HTTPS certificates, no operator rights): each logs its
hint and nothing stops. Tailscale not running yet, or its CLI failing, is tried again every 30 s (`TAILNET_RETRY_MS`)
until it is up, because after a reboot macOS starts the Tailscale app later than the supervisor's LaunchAgent; the
same failure line is logged once, and once the mapping is up the serving generation is swapped (after the gate) for
one that carries the authority. A failure only a person can fix (not installed, no HTTPS certificates, a conflicting
mapping) is not tried again.

The supervisor passes the authority it created to each generation (`PIVOT_TAILNET`), and the generation's server
admits a request only when its `Host` is `<dns>:<port>`, its `Tailscale-User-Login` (set by Serve, never by a client)
is on the allowlist, and an `Origin`, if present, is `https://<dns>:<port>` (`server/admit.ts`). A request carrying
forwarding headers is never treated as local, whatever Host it claims. Funnel is never enabled, so the mapping is
reachable from the tailnet alone. `start:direct` runs without a supervisor and so without a tailnet; it logs one line
saying so. Tailscale must be installed, logged in, with HTTPS certificates enabled in the admin console and, if the
CLI asks for it, `sudo tailscale set --operator=$USER`. `npm run status` prints what the settings ask for; the live
state is in the supervisor's log.

## Release and deploy

Ordinary PRs use local regression checks and GitHub CI. Record live `verify-pivot` as not run (release only); do not send Discord test messages or invoke a model for PR verification.

1. In a dev worktree, run `npm run check` on the release candidate. If the release includes host, core, messenger or Executor changes, run the matching live `verify-pivot` journeys against the exact commit to be tagged. Record the verified commit and evidence before tagging. If a merge changes the candidate commit, verify the new candidate before tagging.
2. After merging, tag the verified commit and publish only the release tag: `git tag v<x.y.z> <verified-commit> && git push origin v<x.y.z>`.
3. On the prod Mac, run `pivot update --dry-run` to see the current release and the highest stable `vX.Y.Z` tag on `origin` without fetching into the checkout or touching the service. Run `pivot update` to deploy it, or `pivot update v<x.y.z>` to deploy a named tag. An already checked-out target is skipped; other updates use `scripts/deploy.sh` from `~/pivot-prod`.

After `npm ci`, `deploy.sh` backs up `bot/config.json` and runs `npm run migrate -w @pivot/host -- --settings-only`. This rewrites renamed settings keys before the release's own `check-config` runs. It leaves state alone and does not rewrite an already current file.

`deploy.sh` stops on any failure and goes back to the previous commit and to the settings file it copied; if the service had restarted it also restores the `pivot.sqlite` backup it took (`~/.pivot/bot/state/backups/<time>/`), which drops Ticket activity since the deploy.

## First time on prod

Use the logged-in macOS user (not `sudo`), with Git, Node.js 24 or newer, npm, and access to the private GitHub repository. Leave `PIVOT_HOME` and `PIVOT_CONFIG` unset. For the commands below, sign in with `gh auth login`; if Git does not already have HTTPS access to the repo, run `gh auth setup-git`.

Save the `pivot` command outside the prod checkout. Download the standalone entry from the exact commit in the command below, not a moving branch. It also works when the installed release predates the CLI. To replace the CLI itself, repeat this step with a newer verified pin.

```bash
mkdir -p "$HOME/.local/bin" &&
  gh api -H 'Accept: application/vnd.github.raw+json' 'repos/devkade/pivot/contents/scripts/pivot.mjs?ref=6a2b9bccbca6c5ff55bc9e0dc9cea2f6001cdffd' > "$HOME/.local/bin/pivot.new" &&
  chmod +x "$HOME/.local/bin/pivot.new" &&
  mv "$HOME/.local/bin/pivot.new" "$HOME/.local/bin/pivot" &&
  export PATH="$HOME/.local/bin:$PATH"
```

Add the `export PATH` line to your shell startup file if `~/.local/bin` is not already on your PATH. For a fresh installation, run:

```bash
pivot install
```

The first run clones `~/pivot-prod` at the highest stable `vX.Y.Z` tag and installs its dependencies. Log in to your model provider with `pi`, put your `config.json` in `~/.pivot/bot`, then run `pivot install` again. The command resumes from the same tag, checks config and model access offline, and installs the `ai.pivot.bot` LaunchAgent. Check `~/.pivot/bot/state/logs/pivot.out.log` for `pivot: open (attempt 1)` to confirm the host opened.

```bash
pivot status       # checkout tag and commit, LaunchAgent state, and the host's status snapshot
pivot --version    # checkout tag and commit, even when the service is stopped
```

The tag identifies the checkout, not the version running in the host process. `status` also reports whether the default LaunchAgent is loaded and points to this checkout. `install` will not replace an existing LaunchAgent. If a prior install failed after writing the plist, inspect the launchd error and clear that installation before retrying. If the loaded LaunchAgent belongs to a different checkout, uninstall it from that checkout first (`npm run launchd -w @pivot/host -- uninstall --yes`); this leaves `~/.pivot` state alone.

## Operator commands

The `pivot` command runs the host tools from `~/pivot-prod`, using that checkout's dependencies. The existing npm scripts still work from their own checkouts.

| Command | What it does |
|---|---|
| `pivot install` | Clone the latest stable tag, install dependencies, validate config, and install the LaunchAgent. |
| `pivot update [vX.Y.Z] [--dry-run]` | Deploy a selected stable tag, or preview it without changing anything. |
| `pivot status` / `pivot --version` | Show the checkout version with or without instance status. |
| `pivot setup <entryId>` | Write settings for an extension through its setup prompts. |
| `pivot check-config` | Validate settings, model access and extensions offline. |
| `pivot prompts` / `pivot instructions` | Print the composed prompts for Main and the Executor. |
| `pivot start` | Run the supervisor in the foreground; refuses the default instance while its LaunchAgent is loaded. |
| `pivot launchd print` / `pivot launchd status` | Show the LaunchAgent definition or its current state. |
| `pivot launchd install --yes` / `pivot launchd uninstall --yes` | Install or remove the default LaunchAgent. |
| `pivot migrate [--settings-only]` | Migrate the current instance, or rewrite only its config keys. |
| `pivot --help` | List all commands without requiring a checkout. |

`PIVOT_HOME` can select a separate instance for the host commands, for example `PIVOT_HOME="$HOME/.pivot-dev" pivot start`. The code still comes from `~/pivot-prod`; use the npm scripts to run code from a dev worktree. `install`, `update` and `launchd` only target the default instance and refuse overrides. Each command accepts `--help`. `scripts/pivot.test.ts` covers command dispatch and dry-run against a temporary HOME and local Git tags.
