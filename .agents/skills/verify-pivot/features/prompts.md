# Prompt layers

The person sets what Main and the Executor start with through one `AGENTS.md` per role and the generated environment section: Main reads `bot/AGENTS.md`, an Executor reads `agent/AGENTS.md`. A person sees it as Pivot knowing which instance it is and following the person's rules.

## Sub-features

- `prompt-environment` gives Main and the Executor the generated instance name, directories, models, and time zone if set in the template.
- `prompt-main` appends `bot/AGENTS.md` to Main's prompt.
- `prompt-executor` appends `agent/AGENTS.md` to the Executor's prompt.
- `prompt-workspace` starts the Executor of a ticket that names a repository in that ticket's own worktree, with the repository's `AGENTS.md` appended.
- `prompt-restart` re-applies a changed file to Main's stored prompt when Pivot restarts.
- `prompt-cap` stops startup, naming the file, when a file is over 16,000 characters.

## How to get to it (user POV)

- Put Main's rules in `$PIVOT_HOME/bot/AGENTS.md` and the Executors' in `$PIVOT_HOME/agent/AGENTS.md`, and restart. A settings file that still has `prompts` or `instructions` stops startup until `migrate --settings-only` deletes the key.
- Ask Pivot in the channel which instance it is. Ask it for work in a named repository that leaves a file.

## Driving it with verify-pivot scripts

Preconditions:

- Baseline from `README.md`, but launch with the fixture: `PIVOT_VERIFY_PROMPTS=$PWD/.agents/skills/verify-pivot/fixtures/prompts $S/launch.sh` (the older variable `PIVOT_VERIFY_INSTRUCTIONS` still works). It copies the fixture's `bot/AGENTS.md` and `agent/AGENTS.md` into the run and makes `$RUN/pivot/project`, a git repository holding `fixtures/prompts/project`. Each file carries canary words that prove which file reached which role.

- **Composition.** Use the `RUN` path printed by launch. Run `PIVOT_HOME="$RUN/pivot" PIVOT_CONFIG="$RUN/config.json" pnpm --filter @pivot/host run promptsivot/host > "$RUN/evidence/prompts-cli.txt"`. Check within each role's block. `== main ==` has the environment section naming `pivot-verify` and both bot canaries (`SOUL-CANARY-7f3a`, `MAIN-CANARY-d812`), but no Executor or project canary. `== executor ==` has the environment section and `EXEC-CANARY-5b21`, but neither bot canary nor `PROJ-CANARY-9c04` (the project's file reaches only a ticket that names the repository).
- **Main.** Run `Q=$($S/say.sh "Which Pivot instance are you?")` and `$S/wait-for.sh "$PIVOT_VERIFY_CHANNEL" . --after "$Q" --timeout 180`. Pivot's channel reply names `pivot-verify` and contains both bot canaries.
- **Executor.** Run the ask, start and result steps of `new-ticket.md`, asking for the work in the repository at `$RUN/pivot/project`. Check for `hello.txt`, `executor-canary.txt` (`EXEC-CANARY-5b21`), and `project-canary.txt` (`PROJ-CANARY-9c04`) in the ticket's worktree `$RUN/pivot/agent/tickets/$TICKET/project`, on a branch `pivot/…`, with `$RUN/pivot/project` itself still on `main` and unchanged. The files are the proof, not the result text. Leave the host running for the restart step.
- **Restart.** Add a unique marker to `$RUN/pivot/bot/AGENTS.md`, then run `$S/crash.sh` and `$S/launch.sh --restart`. On the fresh run, Main owns the first conversation. Read that conversation's latest agent document revision: `sqlite3 -readonly "$RUN/pivot/bot/state/pivot.sqlite" "select r.content from document_revisions r join documents d on d.id = r.document_id where d.kind = '\"pi.agent\"' and d.scope_kind = 'conversation' and d.owner_id = 1 order by r.seq desc limit 1" | grep -F -c '<new marker>'`. Expect 1. A model's reply alone does not prove which revision was stored.
- **Cap.** Write 16,001 characters into `$RUN/pivot/bot/AGENTS.md`, run `PIVOT_HOME="$RUN/pivot" PIVOT_CONFIG="$RUN/config.json" pnpm --filter @pivot/host run check-config -w @pivot/host`, and restore the file. One `FAIL` line names the file and the cap, exit code is 78, and no file content is printed.
- **Proof.** `$S/transcript.sh "$PIVOT_VERIFY_CHANNEL" prompts`, `$S/transcript.sh "$MID" prompts-ticket`, `$S/spans.sh`, `$S/stop.sh`; keep `prompts-cli.txt` and the cap's `check-config` output in private evidence.

## Gotchas

- The fixtures' headings (`# From SOUL.md`, `# From MAIN.md`, `# From EXECUTOR.md`) are what `pnpm --filter @pivot/host run migrate` writes when it merges the old files; they are content, not a leftover.
- The Executor writes `executor-canary.txt` and `project-canary.txt` **where it chose to work**. A model that writes absolute paths elsewhere still proves the layer reached it (it knew the words), but the work-directory check fails; report the drive as failed rather than calling the layer unproven.
- After a restart, Main can still imitate earlier replies. Verify the stored revision, not a change in response format.
- A Ticket keeps the prompt it started with. A retry that switches the Ticket to another Executor creates a new conversation with the running process's prompt. Not driven yet.
- The Executor's result text may mention the canary files. Check the files in `evidence/work/`, not the wording.
- `launch.sh` drops the template's `prompts` and legacy `instructions` settings, which no longer exist.
- `check-config` prints file names and character counts only. `pnpm --filter @pivot/host run prompts` prints the contents, so keep its output out of shared channels if the files hold anything private.
