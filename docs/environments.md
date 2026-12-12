# Environments: prod, dev, lab

Use separate state directories for release, development and lab instances so they cannot share a database or Executor work.

| | prod | dev | lab |
|---|---|---|---|
| Purpose | the always-on Pivot | code work, `verify-pivot` | research, benchmarks |
| Code | a versioned release under `<install dir>/releases` | any development checkout | any lab checkout |
| State | `~/.pivot/{bot,agent}` | `PIVOT_HOME=~/.pivot-dev` | `PIVOT_HOME=~/.pivot-lab` |
| Runs under | launchd (default label `ai.pivot.bot`) | foreground | foreground |
| Discord | its own bot | another bot, a test channel | none |
| Model logins | Pi's (`~/.pi/agent`) | Pi's, shared | Pi's, shared |

Verification runs keep evidence outside the default instance's home. See `verify-pivot` and `verify-environments` for their run roots (`PIVOT_VERIFY_ROOT` and `PIVOT_ENVCHK_ROOT`).

## Start and restart

prod and dev start differently, and each writes its logs into its own home.

| | start and restart | logs |
|---|---|---|
| prod | per-user LaunchAgent installed by `pivot install` | `~/.pivot/bot/state/logs/pivot.out.log` |
| dev | by hand: `pnpm run start:dev` (sets `PIVOT_HOME=$HOME/.pivot-dev`); stop with Ctrl-C or `kill -TERM <pid>` | `~/.pivot-dev/bot/state/logs/pivot.out.log` |

Ready is one `pivot: open (attempt 1)` line in that environment's own log.

## Changes apply while it runs

`pnpm start`, `pnpm run start:dev` and the LaunchAgent run the supervisor, which runs the host as its child. In a checkout, the supervisor builds the console page (`packages/console/dist/`) before the first start, watches the code and gates a saved change with the type checks, the page's build and the config check; a failure leaves the running process as it is. Installed releases do not watch code, carry the page built from their tag, and only run the config check for a settings-triggered swap. `pnpm run start:direct` runs the host alone; in a checkout it builds the page first, and where `pivot-release.json` is present (an installed release, which has no build tools) it starts at once on the page the release carries.

| What changed | How it goes live |
|---|---|
| `extensions/<name>/` (not `test/`, not its `package.json`) | Reloaded inside the running process: the extension facets swap through Chord, then every messenger and Watchdog restarts on the new code. Main, the Harness and running Tickets keep going. A reload that adds, removes or renames a messenger or Executor extension, or that fails, is not applied in place: the first swaps the process, the second keeps the previous extensions and logs why. |
| `packages/{core,host,extension-api}/`, `extensions/<name>/package.json`, the root `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `tsconfig.json` | The process is swapped: the old one closes (SIGTERM) and releases the database, a new one opens it, and Recovery continues the work it had. A Ticket that was running carries on in the new process. |
| `packages/console/` (not `dist/`, not `test/`) | The gate builds the page into a directory of its own beside `dist/` and, only after the type checks and the config check have passed, replaces the three files in `dist/` one by one (a write beside each, then a rename). The process is then swapped like a core change. The host reads the built files on each request and sends them with `no-cache` and an ETag, so a reload of the tab shows the new page. A change that fails any step keeps both the old process and the old page. |
| `packages/e2e/`, tests, docs, `.scratch/` | Nothing. |
| `$PIVOT_HOME/bot/AGENTS.md`, `$PIVOT_HOME/agent/AGENTS.md` | Reloaded and reconfigured: Main gets the new prompt from its next request, an Executor whose Assignment starts after the change gets the new suffix, and a running Executor conversation keeps the one it started with. |
| `config.json`, a live key (table below, `automatic`) | Applied like SIGHUP: the live keys load into the running process, no restart needed. |
| `config.json`, a restart-only key (table below, `automatic swap`) | The process is swapped, the same as a core change. |
| `config.json`, a key only the supervisor reads (table below, `supervisor restart`) | Not applied: the host logs that a supervisor restart is needed, naming the keys (see below). |

Skills apply per request; nothing hot-reloads them separately.

The supervisor also restarts a host that dies (after 1, 2, then 4 s), and waits for the next change after three starts in a row that never opened or after a settings error (exit 78). Its lines are prefixed `pivot-supervisor:` in the same log.

A change to the supervisor's own code swaps the child but keeps the supervisor running its original code. Restart the supervisor to apply changes to its code or to settings that only it reads. The supervisor does not restart itself: it holds the public port and the Tailscale mapping for every generation, nothing but launchd (or a person running `pnpm run start:dev`) can bring it back, and a self-exit would drop the port for exactly the connections it exists to keep. It logs `its own code changed; restart the supervisor` instead.

The console page makes this matter once. A checkout whose supervisor started before the page was built (before the merge that added `packages/console/`) has a gate with no page build, so its first swap across that merge opens a host whose `packages/console/dist/` is empty or stale. For that crossing, install the dependencies first (`pnpm install --frozen-lockfile`; the page build needs Vite), then restart the supervisor once (`launchctl kickstart -k gui/$UID/<label>`, or stop and rerun `pnpm run start:dev`); the new supervisor builds the page before it starts the host. Every later change builds the page in its gate. Keep two things apart when reading a failed gate: the old process keeps running (nothing is swapped), and the old page keeps being served (`dist/` is only touched after every check has passed). Keep a worktree on a separate instance with `PIVOT_HOME`; plain `pnpm start` otherwise uses the default instance.

## Install a checkout

pnpm installs a checkout's dependencies; Node stays the runtime. The root `package.json` pins the version in
`packageManager` (`pnpm@11.8.0`), and corepack — the thing that would enforce that pin — is not part of the Node these
machines run, so pnpm is installed once per machine where a person can see it:

```bash
npm install -g pnpm@11.8.0      # or the standalone installer from pnpm.io, pinned to the same version
pnpm install --frozen-lockfile  # 31 s cold, and it fills the store every install after it shares
```

pnpm keeps one content-addressed store per user (`~/Library/pnpm/store` on macOS) and links every package out of it, so a
second checkout, or a worktree made with `git worktree add <path> -b <branch> origin/dev` and `pnpm install --frozen-lockfile`, installs in about ten seconds and adds around 18 MB of its own.
An Executor runs with its own `HOME` (the agent home), which is not the `HOME` the checkout was installed under, and pnpm
resolves its store from `HOME`: left to itself it would read the tree as one from another store, rebuild it, and with no
terminal to confirm that, stop with `ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY` — or quietly warm a second store. So the
host reads the store its own install came from (`node_modules/.modules.yaml`) and hands it to every shell as
`pnpm_config_store_dir`, so a Ticket's worktree installs from the person's one store with no `HOME` override; the tests
pin that the store is read from that manifest and reaches the shell (`pnpm-store.test.ts`, `bash.test.ts`). Measured by
hand, not by a test: with an agent-like `HOME`, a fresh worktree's install named no store, took 41.4 s and filled a
second 729 MB store; the same install with the store named took 17.5 s from the person's store and added nothing to the
store under `HOME`, and a tree already installed from another store stopped with
`ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY` until the store was named. `pnpm_config_store_dir` rather than
`npm_config_store_dir`: pnpm 11.8.0 read the first and ignored the second (`bash.test.ts` asks pnpm for its own answer).

`pnpm run <script>` does not prove the tree first: `verify-deps-before-run` is off (pnpm's default, named nowhere in this
repository) and stays off. An install belonging to the tree is an install a person or the Ticket's own
`pnpm install --frozen-lockfile` runs, and the store above is what makes it work from any worktree.
A dependency that ships an install script fails the whole install until it is named in `pnpm-workspace.yaml`'s
`allowBuilds`, which is the decision table for those scripts and says `false` for all four today
([CODING_STANDARD](../CODING_STANDARD.md), Dependencies).

## Set up dev or lab once

```
export PIVOT_HOME=~/.pivot-dev            # or ~/.pivot-lab
mkdir -p -m 700 "$PIVOT_HOME/bot" "$PIVOT_HOME/agent"
pnpm --filter @pivot/host run setup <entryId>   # writes $PIVOT_HOME/bot/config.json
pnpm --filter @pivot/host run check-config
pnpm run start:dev                              # dev; lab: PIVOT_HOME=~/.pivot-lab pnpm start
```

Use separate messenger accounts for different instances (`botId`). Lab's config has no messenger entry. Benchmarks under `packages/e2e/eval` build their own world and need no host. `PIVOT_HOME` must be absolute.

### Work on the page alone

The console page is `packages/console/` (React, TypeScript, Tailwind, built by Vite). Against a running host, serve it with hot reload from a second port and open that port:

```
PIVOT_URL=http://127.0.0.1:<host port> pnpm --filter @pivot/console run dev
```

The dev server listens on 127.0.0.1 only. It proxies `/api` to `PIVOT_URL` (default `http://127.0.0.1:4780`) and sends the host's own address as the Origin, which the host requires of a write, only for a request whose own Origin is the dev page's (`http://127.0.0.1:<dev port>` or `http://localhost:<dev port>`); a write with a missing, `null` or foreign Origin is refused with 403 before it reaches the host (`packages/console/dev-proxy.ts`). `pnpm run build:console` writes the three files the host serves (`index.html`, `app.js`, `app.css`) to `packages/console/dist/`, which git ignores.

## Prompts per environment

Each environment tells Main and the Executor who it is through one file per role, read once at start:

- `$PIVOT_HOME/bot/AGENTS.md`: Main's rules. The host reads it for Main.
- `$PIVOT_HOME/agent/AGENTS.md`: the Executors' rules. A Ticket's cwd is `agent/tickets/<id>`, so searching upward from there reaches this file and never `bot/`.
- A Ticket's workspace: the `AGENTS.md` files of the repository the Ticket names, for that Ticket's Executor alone (below). The `prompts.projects` setting that quoted the same checkouts into every Executor is gone; a settings file that still has `prompts` (or the older `instructions`) stops with exit 78 until `pivot migrate --settings-only` (`pivot update` runs it) deletes the key.

Those two files are the person's own customization of their instance, not where Pivot's behaviour is set. The report contract, the routing rules, safety and the rules each tool follows are the product's, written in `packages/core/prompts/**`, in the tool descriptions built from it and in the bundled skills, and an instance file only adds a layer below the core's own text: it can neither edit that text nor remove it. A rule only an instance file states reaches one deployment in one role and stops holding the moment its owner edits their own file (`packages/core/test/product-rules.test.ts`, `packages/host/test/prompts.test.ts`).

A Ticket with a workspace (the repository Main names in `create_ticket`) adds one more layer for its own Executor. This applies to an Executor that runs in Pivot's own conversations (the built-in one); an external Executor gets the Ticket's directory as before. The host makes the worktree `agent/tickets/<id>/<repository name>`. It asks the repository's remote (`origin`, else its only remote) which branch is its default, fetches that branch by name, whatever the clone's fetch refspec, and starts a new branch from it that tracks nothing. A `base` Main passes is used instead (after a plain fetch); a branch that already exists is checked out as it is. A repository with several remotes and none named `origin` needs a `base`; one with no remote starts from its own `HEAD`. Git runs with the host's own `HOME`, which holds the person's git credentials; an Executor's shell has the agent home and none. Only `PATH`, `HOME`, `USER`, `LOGNAME`, `LANG`, `LC_ALL`, `TMPDIR` and `SSH_AUTH_SOCK` pass to git. SSH runs in batch mode, and hooks and fsmonitor are off, so a hook a Ticket wrote into the shared `.git` does not run as the host. The repository's other config (a filter, a credential helper) is not sandboxed: an Executor's shell already runs as the same OS user with every file open to it. One git operation runs per repository at a time.

If the fetch or the worktree fails, Pivot does not fall back to the checkout's stale state. The Executor starts in the Ticket's directory, its prompt names the reason, and it reports blocked. The next message to the Ticket tries again, and once the worktree is made it moves the same conversation there. A blocked Report keeps the Ticket's period open, so that message is a delivery into the same conversation rather than a new period, and the hand-over of a pending delivery is what makes the worktree, whether a running process recorded the message or Recovery replays one a crash left; a Ticket that ended takes the message as a Resume, whose start phase does the same. The Executor's cwd is the worktree. The repository's context files inside the worktree follow the instance context as quoted project layers: the files a coding agent reads for a session started there, the first of `AGENTS.override.md`, `AGENTS.md`, `AGENTS.MD`, `CLAUDE.md` or `CLAUDE.MD` in each directory. They are read once, when the conversation is created or moved, as a coding agent reads them at its start. A worktree already there on the Ticket's branch is reused, so a start that runs again after a crash makes nothing new; one a crash left half made (still locked `initializing` by git) or an empty directory in its place is made again. Worktrees and branches stay after the Ticket ends.

Text both roles need is written in both files. There are no `SOUL.md`, `MAIN.md` or `EXECUTOR.md`; a home that still has them does not start (exit 78) until `pnpm --filter @pivot/host run migrate` has run.

Pivot adds a generated environment section (instance name, state and work directories, models, and the display zone when it is not UTC) to both roles, so an instance always knows what it is even without files. A file over 16,000 characters stops startup (exit 78). Edits reach Main from its next request and an Executor from its next Assignment; a running Executor conversation keeps the prompt it started with. Run `pnpm --filter @pivot/host run prompts` to see the text each role would get, and `check-config` to list the files found.

## A model requested for one Ticket

By default an Executor uses `models.executor`, or its configured Executor entry's model override. When a person explicitly asks for a model for particular work, Main passes `model: { provider, model }` to `create_ticket`. Main must not choose a model on its own judgement; if the name is ambiguous, it asks the person for the exact provider and model id. Pivot checks the provider, model and credential against the same Pi registry used by `check-config`; a missing model or credential returns `invalid_input` before a Ticket or thread is created.

The requested model belongs to that Ticket, overrides its Executor's configured model, and is retained on resume, retry and reopen even if the configured default changes. Ticket detail (`read_tickets`), candidate cards, status output, Main's compaction snapshot and the console's active Ticket head show this override; an omitted choice leaves existing text and execution unchanged. It does not change `models.executor` or Main's model. Both `provider` and `model` are required. An external Executor without an agent profile manages its own model, so a model override for it is refused before creation; a retry also refuses a switch to such an Executor when the Ticket has a model override. The choice is fixed at creation; a later model request needs a new Ticket. If that model or its credential later becomes unavailable, Pivot does not silently switch to the default: the provider request fails. `ticket-model.test.ts` covers selection, refusal, default behaviour and reopen/resume.

## A thinking level requested for one Ticket

Every Executor's Tickets run at one level: `models.executor.thinkingLevel`, or the shared `models.thinkingLevel` when the Executor's own model entry names none. An Executor that names a level of its own (`executors.builtin.thinking` for the built-in one) outranks both, and a person's request for one Ticket outranks that. Set `models.executor.thinkingLevel` to give every Executor a level of its own; set `executors.builtin.thinking` only to narrow the built-in Executor while the others keep the shared one. A level is one of Pi's: `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`.

When a person explicitly asks for a thinking level for particular work, Main passes `thinkingLevel` to `create_ticket`. Main must not choose a level on its own judgement. An unknown level returns `invalid_input` before a Ticket or thread is created, and so does a level for an Executor that manages its own session: a level Pivot cannot apply is refused rather than shown. The level belongs to that Ticket, is kept on resume and reopen, and shows in Ticket detail (`read_tickets`), candidate cards, status output, the compaction snapshot and the console's active Ticket head as the level that was asked for; an omitted level leaves existing text and execution unchanged. A level the chosen model does not support is kept and shown as asked, exactly as a configured level is: Pi maps each level through the model's own `thinkingLevelMap` when it sends the request. An Executor conversation that already exists keeps the level it was created with, so a changed setting reaches the next Ticket rather than one already running. Retry refuses a switch to an Executor that cannot apply it. `ticket-thinking.test.ts` covers the configured level, the precedence above it, refusal, default behaviour and resume.

## The language a Report is written in

An Executor writes what the person reads — a Report's text, its evidence, its questions and its progress notes — in the language the person wrote the request in. The language is read off the person's own message when the Ticket opens, by script: Hangul is Korean, kana Japanese, Han Chinese when no kana is there, the scripts of Russian, Greek, Arabic, Hebrew, Hindi and Thai their own language, and Latin letters English. It is read from that message and not from the brief, because the brief is Main's own writing and can be in another language: a Korean request described in an English brief used to be answered in English. Code, identifiers, commands, paths, quoted text and raw command output stay as they are whatever the language line says.
The language belongs to the Ticket and is kept across its periods, so a resumed or retried Ticket reports in the same one, and it reaches every follow-up the Ticket's Executor is handed. `reportLanguage` in the settings file names one for every Ticket instead of reading it, which is what a person who writes in several languages wants. Two limits are worth naming, and `reportLanguage` settles both. Reading by script takes any Latin-script language for English, so German, French, Spanish and the rest need the setting. And it reads the other way too: an English message quoting a Korean sentence reads as Korean. `report-language.test.ts` covers detection, the line the Executor reads, a follow-up, the instance's override and a Ticket opened from a Korean request; `config.test.ts` covers the settings file.

## Tuning

Optional keys in `config.json`. Leave one out and the default stays. Every key below applies on its own: `automatic` loads it into the running process with no restart, `automatic swap` swaps the process for it the same as any other core change, and `supervisor restart` needs the supervisor itself restarted by hand (see Changes apply while it runs). Counts and sizes, plus a few wall-clock thresholds a person thinks of in time, each with its unit in its name (`…Ms`, `…Seconds`, `…Days`).

| Key | Meaning | Default | Applies |
|---|---|---|---|
| `models.executor.thinkingLevel` | Thinking level for every Executor's Tickets, unless an Executor names one of its own or a Ticket asks for one | `models.thinkingLevel` | automatic |
| `executors.builtin.maxTurns` | Tool rounds the built-in Executor takes in one run. A run cut off at the cap is continued for up to three more runs and then ends with a `failed` Report, so one Ticket can take four times this many rounds | 120 | automatic |
| `executors.builtin.model` | The model the built-in Executor's Tickets run on | `models.executor` | automatic swap |
| `executors.builtin.thinking` | Thinking level for the built-in Executor's Tickets, which outranks `models.executor.thinkingLevel` for that Executor alone | `models.executor.thinkingLevel` | automatic swap |
| `executors.builtin.extensions` | Durable extensions added to the built-in Executor by name | none | automatic swap |
| `executors.builtin.images` | Downscale a large image in `read`, Main's and the Executor's; off, an image over the model's size limits is refused | true | automatic swap |
| `executors.builtin.codemode.enabled` | The codemode experiment: a script calls the session's tools | true | automatic swap |
| `executors.builtin.codemode.inlineBudget` | Tokens (characters / 4) the codemode section may spend listing tools for scripts; 0 lists none | 0 | automatic swap |
| `main.codemode.enabled` | The codemode experiment for Main: a script composes Main's own tools (measured, kept off) | false | automatic swap |
| `main.codemode.inlineBudget` | Tokens the Main codemode section may spend listing tools; 0 lists none | 0 | automatic swap |
| `main.loopRounds` | Opt-in loop stop: rounds in a row of the same tool calls (names and arguments; results are not compared) in one Main run, with no new input, before Main is told it is repeating itself; after as many more of the same calls the run ends, what queued behind it reaches Main, and a person the run still owed an answer is asked for once more. 0 turns it off | 0 | automatic swap |
| `runtime.restartLimit` | Crash restarts in a row before a task ends | 5 | automatic swap |
| `runtime.compaction.enabled` | Compact Main's context near the model window | true | automatic swap |
| `runtime.compaction.reserveTokens` | Room kept free for the answer | by Main's model window: 16384 below 500k tokens, 32768 from 500k | automatic swap |
| `runtime.compaction.keepRecentTokens` | Recent context a summary keeps verbatim | by the window: 20000 below 500k tokens, 40000 from 500k, 60000 from 1M | automatic swap |
| `runtime.compaction.backgroundTokens` | Background compaction starts this far below the threshold; 0 turns it off | by the window: 32768 below 500k tokens, 65536 from 500k, 131072 from 1M | automatic swap |
| `logs.maxBytes` | Size in bytes past which the supervisor copies `pivot.out.log` / `pivot.err.log` to `<name>.1` and empties it (checked at start and hourly) | 10485760 | read at each check |
| `logs.keep` | Rotated copies kept per log file | 5 | read at each check |
| `telemetry.retentionDays` | Days raw telemetry (spans and 10 s metric rows in `telemetry.sqlite`) is kept before it is pruned | 90 | automatic swap |
| `reportLanguage` | Language every Report, question and progress note is written in, as a tag such as `ko`; code, identifiers, commands and quoted output stay as they are. Absent, each Ticket reads the language off the person's own message that opened it. Reading by script names Korean, Japanese, Chinese, Russian, Greek, Arabic, Hebrew, Hindi and Thai, and takes any Latin-script message for English | the language of the message that opened each Ticket | automatic swap |
| `timeZone` | IANA zone the times in text a person or a model reads are shown in (read tools, `status`, Watchdog notices); state and the person's JSON stay UTC. Log lines (`pivot.out.log`, `pivot.err.log`) are stamped on the machine's own zone with its offset, whatever this says | the machine's zone (`UTC` when the OS names none) | automatic swap |
| `extensions.<messenger>.settings.catchUpMaxPerThread` | Messages one catch-up pass reads per channel or thread; a channel or thread with more is read again in another pass about 5 s later | 500 | automatic swap |
| `extensions.<watchdog>.settings.silentThreadMs` | How long an open Ticket's thread may stay without a single message before the Watchdog raises `ticket-silent` (the core itself posts one fact-only line after a minute of silence; this is the alarm when even that did not land). It replaces `receiptPendingMs`, which a settings file may no longer name | 900000 | automatic swap |
| `extensions.tool-bash.settings.backgroundSeconds` | Seconds one shell command may hold its call, in Main and in an Executor alike; one still running then keeps running as a background job of that role (Main's, or the Ticket's), with the timeout it started with, and its result arrives as a message that starts the next run; 0 leaves both roles on the plain tool, with no default timeout | 60 | automatic swap |
| `extensions.skills.settings` | `paths` to look for `SKILL.md` and `include`, the shared skills to allow; `"*"` allows every shared skill not marked `disable-model-invocation: true` (name one beside it to add it). Bundled skills load first; an allowed shared copy with the same name overrides them, then the agent's own copy wins. A skill folder may be a symbolic link. The list costs one line of up to about 300 characters per skill on every request of each role that gets it (and holds `read` or `bash`). A `SKILL.md` added or edited on disk shows at the next request | bundled `report-templates` plus `~/.agents/skills` (nothing allowed) and `agent/.agents/skills/` (all) | automatic swap |
| `extensions.skills.settings.scope` | Which role gets the skills list: `executor`, `main` or `both`; the Entries panel switches it too. A change reaches Main at the next start and an Executor at its Ticket's next Assignment (a new Ticket, or a resumed one); an Assignment already running keeps the list it started with (untested) | `executor` (Main gets no list) | automatic swap |
| `server.enabled` | Serve the HTTP API and the webhook routes from the host itself. False: nothing binds a port | true | automatic swap |
| `server.port` | Local port the host's server listens on | an ephemeral port chosen at startup, or 4780 when `server.tailscale.enabled` is true | supervisor restart |
| `server.tailscale.enabled` | Publish the server on this machine's tailnet over Tailscale Serve (HTTPS, tailnet only, never Funnel) | false | supervisor restart |
| `server.tailscale.allow` | Tailscale logins that may reach Pivot from the tailnet | the machine owner's login | supervisor restart |
| `server.maxStreams` | Live follow streams at once; over it a follow answers 429 | 32 | automatic swap |
| `server.maxPending` | Connections the supervisor holds on the public port while a generation swaps or restarts; past it the oldest is answered 503 | 64 | supervisor restart |
| `update.check` | Compare this checkout with its `origin` and show the console's header chip: the commits it is behind, the `Unreleased` lines they added, what an update would need afterwards, and whether an install or a console build is owed. The install is owed when `pnpm-lock.yaml` and the copy pnpm wrote at `node_modules/.pnpm/lock.yaml` differ in content, and when there is no such copy or the lock cannot be read: identical bytes are the lock `node_modules` was installed from, whatever the two files' dates say. It reads only: one `git fetch origin` an hour per checkout, shared with every Pivot running from it through that checkout's `FETCH_HEAD` mtime and a `pivot-update.lock` in the clone's common git directory (git runs without `gc` or maintenance), and nothing is ever applied | true | automatic swap |
| `PIVOT_TEST_CONCURRENCY` (environment, not `config.json`) | Test files one `node --test` of the repo's test scripts runs at once, unless the run passes its own `--test-concurrency` | 4 | each run |
| `PIVOT_TEST_TIMEOUT_MS` (environment, not `config.json`) | Milliseconds one test of the repo's test scripts may run before it is cancelled, unless the test sets its own `timeout` or the run passes `--test-timeout`; with `--test-force-exit`, a file whose test left a handle open still ends | 300000 | each run |
| `PIVOT_CHECK_LOCK_MAX_SECONDS` (environment, not `config.json`) | Seconds one run may hold the machine's test slot; a run still going then is stopped with everything it started and ends with 124. Raise it for a release's run of every kill test if that takes longer | 3600 | each run |
| `PIVOT_CHECK_LOCK_PORT` (environment, not `config.json`) | Port on 127.0.0.1 of the machine's one slot for test runs and checks, which the check scripts and the bash tool share (see `docs/ci.md`) | 47317 | each run |

Every conversation, Main's and each Ticket's Executor, follows one common policy from the Harness: automatic compaction with the
thresholds above, chosen by the context window of the model that reads it, Durable's own retry of a failed model request, and
a failed run leaving the inputs behind it queued. `runtime.compaction` overrides the compaction part for Main alone: the fields
it sets win over the common policy, the fields it omits stay on it, and an Executor conversation never takes them
(`packages/core/test/harness-policy.test.ts`).

A built-in Executor run that ends on a provider failure after Durable's own retries is resumed only when the failure may pass: a
rate limit, a server error or a dropped connection, as pi-ai's retry classifier reads the provider's text. The resumes wait 1, 5,
15 and 30 minutes, then the Ticket's run ends with a `failed` Report. Any other failure, a context overflow above all, ends it at
once with a `failed` Report that quotes the provider, because the same conversation would get the same refusal
(`packages/core/test/builtin-self-check.test.ts`, `341-executor-model-error.test.ts`). A model whose `contextWindow` in
`models.json` is larger than what its provider accepts is not compacted in time and ends this way; set the real window.

### Compacting on request

A person can compact one conversation now instead of waiting for the threshold: type `/compact` in the console's
composer, optionally followed by what to keep (`/compact keep the invoice range`), in the conversation to compact (Main,
or a Ticket's view for its Executor), or use the HTTP API (`GET /api/compaction?conversation=main|<ticketId>` for the size and what runs,
`POST /api/compaction` with `{ conversation?, requestId, instructions? }` to start one, `POST /api/compaction/abort` with
`{ conversation? }` to stop one; the writes need the same loopback `Origin` as every other write, for example
`curl -H "Origin: http://127.0.0.1:<port>" -H 'content-type: application/json' -d '{"requestId":"r1"}' http://127.0.0.1:<port>/api/compaction`).
It goes through Durable's own compaction task, so Main's summary is still the ticket-state snapshot and an Executor's is
Durable's summarizer; the words in `instructions` become the summarizer's focus, or a `kept on request:` line at the end
of Main's snapshot. A second request while any compaction runs in that conversation is refused as busy; a repeat of a
`requestId` starts nothing. Recovery finishes a request a restart interrupted (`packages/core/test/manual-compaction.test.ts`,
`packages/core/test/recovery/manual-compaction-recovery.test.ts`). The `pivot` launcher has no compact command: it runs
the installed host's offline tools and holds no client of a running host's API, so curl or the console is the way in.

What it costs: Main's summary makes no model call. The one-time cost is that the next response writes the new, short
prefix (the snapshot plus about `keepRecentTokens` of recent context) to the prompt cache instead of reading the old one;
at Opus 5.5's $5 per million cache-written tokens that is about $0.1, after which each response reads tens of thousands of
tokens instead of ~800k (about $0.16 a response at $0.20 per million). An Executor's summarizer reads the part it
compacts once, uncached: about $3 for 800k tokens at Opus 5.5's $4 per million input.

The command runs as Pi's interactive `/compact` does and is never sent to Main or the Executor. Typing `/` at the
start of the composer opens the command menu (filtered as you type; ↑ ↓, Tab to insert, Enter, Esc to close); its
`/compact` row shows the cost note below for the open conversation. The command's line in the transcript shows it
running with a Stop, then the tokens before and after and how long it took, or why it did not. `/help` lists the
commands. A draft that starts with an unknown `/name` stays in the composer with an error; start it with a space to send
it as a message. A path such as `/tmp/notes.md` is sent as usual (`packages/console/test/commands.test.ts`,
`packages/e2e/test/console/slash.e2e.test.ts`). The other commands act on the open conversation the same way:
`/model [provider/model]` and `/thinking [level]` open their pickers or, given a name, change to it; `/copy` puts the
newest answer on the clipboard as written; `/session` shows the model, the message counts and the tokens and cost of
what the page has read, and the conversation's size as the host counts it; `/clear` starts Main's context over (see
[Starting the session over](#starting-the-session-over)). Esc in Main's composer while Main works stops
Main's run, as the header's 중지 does; an open slash menu, picker, panel or sheet closes first, and Esc in a Ticket's
composer stops nothing (`packages/e2e/test/console/commands.e2e.test.ts`).

Main has no tool to compact itself: when to give up the verbatim context is a person's call, compaction already runs on
its own near the window, and a tool Main calls mid-run would drop the context the run is using.

### Starting the session over

Compaction replaces the old context with a summary, so summaries of summaries pile up as a long Main session goes on.
`/clear` throws the context away instead: type it in Main's composer, or send it in a Thread, or `POST /api/clear` with
`{ requestId }` (the same loopback `Origin` as every write). Main's next request then carries its system prompt and the
snapshot compaction writes (the open Tickets with their questions, the newest ended ones, no digest of what was said),
and nothing else (`packages/core/test/clear.test.ts`).

Nothing durable is lost, because none of it lived in the context: Tickets, Reports, Threads, the Inbox, open questions
and the transcript are their own records, `read_tickets` reads them, and the console keeps drawing every row it already
had, with a `세션 초기화` divider where the session started over. An answer the run was writing still lands in the
transcript. A message already waiting in Main's queue is not dropped either: Durable places queued writes before queued
inputs, so a Report or Trigger waiting behind the reset lands in the new context and is answered there.

While Main is mid-turn nothing is cut mid-request: the reset is placed at that run's next boundary and the answer says
`queued`. A boundary with tools ends that run `unanswered` and what waited behind the reset answers in the fresh context,
so an answer Main was still writing is left unfinished — what it already committed stays in the transcript, which is what
a person asking to start over is asking for. The header names the Tickets as they stood when the reset was admitted (its
`asof=` line says when), so `read_tickets` stays the current truth. A repeat of a `requestId` clears nothing again.

Only a person's Trigger reaches it. A Watchdog's notice saying `/clear` is relayed as a message like any other, and a
Trigger handed straight to a Ticket (`deliverTo`) is that Ticket's. The Trigger's record and the reset are stored in one
commit, and the Thread is told about it afterwards; a crash between the two loses that one line and nothing else, because
the reset is already in the transcript. Inside a Pivot Thread every message counts as
addressed, as it does for every other Trigger, so anyone who can post there can clear the session; a mention-addressed
`<@pivot> /clear` in a channel where Pivot is addressed by name is not the command (only the bare word is), and a leading
space sends the word itself as a message.

Compaction and `/clear` take nothing away from what Main can read back. A reply to one of Main's own messages, or to a
relayed Report, can name that message's entry id on the trigger card's `in reply to:` line, and the `read_entry` tool then
returns that entry as the console draws it: what kind it is, when, and the whole text, with an optional `around` for the
entries beside it. The transcript is never rewritten, so the message a person points at reads whole after the compaction or
the reset that took it out of Main's context; ids are global, so an id from a Ticket's Executor conversation is refused
(`packages/core/test/read-entry.test.ts`). No source sends an entry id yet: the console's reply UI is where a person will
pick the message to point at, and until then the line names the platform message id alone.

## The host's own HTTP server

The host serves everything over one HTTP surface itself (`packages/host/src/server/`): the page (`server.staticDir`,
the four files `pnpm run build:console` writes to `packages/console/dist/`, including the lazy `diagram.js` renderer, sent with `Cache-Control: no-cache` and an ETag), the person's API (`/api/...`)
and the push slot, where every extension entry that binds the `webhook` attach point gets its routes mounted at
`/webhooks/<entryId><path>`. A request is admitted by one table (`server/admit.ts`): loopback or an allowed tailnet
login for a person's route, an Origin on top for a write, and Tailscale Funnel for push routes alone, which the
extension authenticates itself (a `public` route cannot answer 2xx without a `VerifiedSender`). A webhook body is
bounded at 1 MiB and 64 headers (`WEBHOOK_BODY_BYTES`, `WEBHOOK_MAX_HEADERS` in `@pivot/extension-api`).

`server.port` is absent by default, which takes an ephemeral port so two Pivots on one machine never collide; pin it
to reach the same port every restart. `server.enabled: false` means no server object is built at all, so nothing
listens, the supervisor binds no port either, and `pnpm --filter @pivot/host run status` prints `server: off`.

Under the supervisor the public port belongs to the supervisor, not to a Pivot generation (`packages/host/src/proxy.ts`).
It copies bytes to whichever generation holds the database and holds connections while none does, so a swap costs a
request its latency instead of its connection, and `server.port` changes only take effect on a supervisor restart.
A swap overlaps: the next generation loads its settings, composes its extensions, mounts its webhook routes and binds
its own loopback port before the old one is asked to release the database, so a settings, compose or bind failure is
caught while the old generation still serves. Installs and updates use the separate activation and rollback procedure below.

When a source-checkout upgrade first adds the lazy `diagram.js` asset, restart the supervisor from the updated checkout
before publishing the new console. The old supervisor retains its three-file publisher across child swaps; its staged
build now stops with restart instructions instead of discarding the renderer and replacing the live page. The new
publisher advertises its four-file contract to the build (`console-assets.test.ts`, `console-page.test.ts`).

## Remote access

The console process, its own LaunchAgent and the old Unix socket it talked to are gone (structure 11): one
process serves the page, the API and the webhook routes on one port. `server.tailscale.enabled: true` publishes that
one port on the configured tailnet for remote access.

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
CLI asks for it, `sudo tailscale set --operator=$USER`. `pnpm --filter @pivot/host run status` prints what the settings ask for; the live
state is in the supervisor's log.

## Release and deploy

Pull requests merge into `dev`, the default branch, and `main` holds releases: a release gathers what is on `dev` and brings it to `main`. `main` takes releases only, with no direct fixes. At a release, merge `dev` into `main` with a merge commit, run the steps below on that `main` (the release commit lands there), then merge the release tag back into `dev`; the [release-tag skill](../.agents/skills/release-tag/SKILL.md) has the order.

Ordinary PRs use local regression checks and GitHub CI. Record live `verify-pivot` as not run (release only); do not send Discord test messages or invoke a model for PR verification.

1. Fetch tags. Run `.agents/skills/release-tag/scripts/release-bump.sh <version>` and `node scripts/release-changelog.mjs prepare <previous-tag> <new-tag> <YYYY-MM-DD> --base origin/main`. If the changelog tool reports entries under a previous version, move those entries to `Unreleased` by hand and rerun. `--base` holds a section recorded after its tag (`## 0.2.0`) as `main` has it, and lets it give up only lines its tag never carried, moved to `Unreleased`. Review and commit the result. See the [release-tag skill](../.agents/skills/release-tag/SKILL.md) for choosing a version and getting approval.
2. With the release commit on `main`, run `node scripts/release-changelog.mjs check <previous-tag> <new-tag> --base origin/main`, `pnpm run check:changelog --base origin/main`, and `PIVOT_KILL_SET=all pnpm run check` on the exact candidate. For host, core, messenger or Executor changes, also run the matching live `verify-pivot` journeys on that commit. Record the commit and evidence before tagging. Use the commit subject `Release v<x.y.z>` and the heading `## <x.y.z> — <YYYY-MM-DD>`.
3. Tag the verified commit, run the tag checks, build the assets locally, then publish the tag and release. The builder reads the tagged tree, not local changes. Never move a published tag or replace its assets; cut a new version instead.

```bash
# Set tag, verified_commit, notes, and a new output directory outside the checkout first.
git tag -a "$tag" "$verified_commit" -m "$tag" &&
  node scripts/check-release.ts --tag "$tag" &&
  node scripts/check-changelog.ts --tag "$tag" &&
  node scripts/release-notes.ts --tag "$tag" --body --out "$notes" &&
  node scripts/build-release.mjs "$tag" "$out" &&
  git push origin "refs/tags/$tag" &&
  gh release create "$tag" --verify-tag --title "$tag" --notes-file "$notes" \
    "$out/pivot-runtime.tar.gz" "$out/pivot-release.json"
```

`notes` is the output file for the new version's changelog entries. Tags without both published assets are not installable. Check the tag workflow's result before activating the release.

The builder also builds the page from the tagged tree, in a scratch copy with its own install, and adds `packages/console/dist/{index.html,app.js,app.css,diagram.js}` to the archive beside the tree's own entries, so an installed release needs no toolchain.

`pivot check` compares the installed tag with the latest stable release that has both assets, or with `--tag vX.Y.Z`. It changes nothing: exit `0` means no newer target, `3` means a newer release is available, and `1` means the check failed (`2` for invalid arguments). `pivot update --dry-run` prints the pinned target without staging or restarting anything.

`pivot update` applies the latest stable release; `pivot update vX.Y.Z` selects a named release. `pivot update --from <folder>` reads `pivot-runtime.tar.gz` and `pivot-release.json` from that folder instead of downloading the archive; it still fetches the published manifest for comparison. Both paths match the manifest's tag object and commit to the published tag, then check the archive's SHA-256 and embedded commit before extraction. This trusts the repository's release publishers and is not independent signing.

Staging unpacks the archive and runs `pnpm install --prod --frozen-lockfile --ignore-scripts` on the lock the archive carries, so a release needs pnpm on the machine and nothing from the registry that the store or the network cannot provide. An archive built before the switch carries `package-lock.json` and no pnpm lock, so this launcher refuses it: install such a tag with the launcher from its own commit. A release already staged as `previous` needs no install, so `pivot rollback` still reaches it. Activation stops the previous service, backs up config and the two SQLite files (`pivot.sqlite` and `telemetry.sqlite`), migrates settings, and runs the candidate's offline config check. It atomically switches `current`, starts the service and waits for a new `pivot: open` log entry. After a successful switch it records the old release as `previous`. On failure it restores the old link and settings and, if the candidate may have written to SQLite, restores both backups before restarting the original service (a release can migrate `telemetry.sqlite` in place, which the old release then cannot open). `pivot rollback [--expect vX.Y.Z]` activates `previous` through the same transaction. A successful rollback makes the release it replaced the new `previous`; it does not revert successful writes made after the earlier update, so after an upgrade that migrated a SQLite file, restore the pre-update backup (or delete `telemetry.sqlite`) before running it.

There is no `--no-restart`: launchd follows `current` and can relaunch on its own. Switching the link while the old host is running would let a new release start without the stopped-state backup, migration, or readiness check.

## First installation

Use the logged-in macOS user with Node.js 24 or newer, Pi 1.5.0 or newer for model login, pnpm 11 (the version the root `package.json` pins), Git, and authenticated GitHub CLI access. For a private repository, run `gh auth login` and, if Git cannot read the tags over HTTPS, `gh auth setup-git`. Leave `PIVOT_HOME` and `PIVOT_CONFIG` unset. Override `PIVOT_INSTALL_DIR` or `PIVOT_LAUNCH_AGENT_LABEL` only if needed, and use the same values for subsequent CLI calls. The default installation directory is `$HOME/.local/share/pivot`.

Save the standalone launcher outside the installation. Set `PIVOT_CLI_COMMIT` to the verified full commit ID that contains this launcher, not a moving branch.

```bash
mkdir -p "$HOME/.local/bin" &&
  gh api -H 'Accept: application/vnd.github.raw+json' \
    "repos/devkade/pivot/contents/scripts/pivot.mjs?ref=${PIVOT_CLI_COMMIT:?set a verified full commit ID}" > "$HOME/.local/bin/pivot.new" &&
  chmod +x "$HOME/.local/bin/pivot.new" &&
  mv "$HOME/.local/bin/pivot.new" "$HOME/.local/bin/pivot" &&
  export PATH="$HOME/.local/bin:$PATH"
```

Log in to your model provider with Pi, put `config.json` under the default instance's `bot/` directory, and run `pivot install` (or `pivot install vX.Y.Z`). A retry reuses a prepared release. `pivot install --prepare` only stages it without changing settings or launchd. Use a dedicated installation directory: the installer does not overwrite a Git checkout or an existing service, and instance state stays outside the installation.

## Operator commands

The launcher runs the active release's host tools. The existing pnpm scripts still work in their own checkouts.

| Command | What it does |
|---|---|
| `pivot install [vX.Y.Z] [--prepare]` | Stage a release, or also validate config and install the LaunchAgent. |
| `pivot check [--tag vX.Y.Z]` | Read-only comparison with a published release. |
| `pivot update [vX.Y.Z] [--dry-run]` / `pivot update --from <folder> [--dry-run]` | Activate or preview a published release. |
| `pivot rollback [--expect vX.Y.Z]` | Activate the retained previous release, optionally asserting its tag. |
| `pivot status` | Show the installed artifact, loaded service and offline snapshot separately. |
| `pivot status --install` | Identify a release installation or source checkout. Verify release links, archive hashes, embedded commits and archived files (not installed dependencies); exit `1` with a repair hint on a problem. |
| `pivot version` / `pivot --version` | Print the installed tag and commit and the Node.js, Pi and pnpm minimums, without loading config. |
| `pivot uninstall --yes [--stop]` | Remove the release directory, its LaunchAgent definition and the launcher at the documented path. Refuse a loaded service without `--stop`. Keep config, SQLite and backups. |
| `pivot setup <entryId>` | Write extension settings through setup prompts. |
| `pivot check-config` | Validate settings, model access and extensions offline. |
| `pivot prompts` | Print the composed prompts. |
| `pivot start` | Run the supervisor in the foreground; refuses the default instance while its service is loaded. |
| `pivot launchd [print\|status\|uninstall --yes]` | Inspect or remove the service definition without removing instance state. |
| `pivot migrate [--settings-only]` | Migrate the instance layout or rewrite only config keys. |
| `pivot --help` | List commands without an installation. Each command has `--help`. |

Use the pnpm scripts to run from a worktree. `PIVOT_HOME` can select a separate instance for host commands. Installation changes and `launchd` refuse `PIVOT_HOME` and `PIVOT_CONFIG` overrides. The owner runs `install`, `update`, `rollback` and `uninstall` from a terminal, not from a Pivot agent shell. Read-only previews and checks remain available in agent shells. See `scripts/pivot.test.ts` for the temporary-installation and rollback scenarios.
