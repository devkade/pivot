# Prompt layers

The person sets what Main and the Executor start with through one `AGENTS.md` per role and the generated environment section: Main reads `bot/AGENTS.md`, an Executor reads `agent/AGENTS.md`. A person sees it as Pivot knowing which instance it is and following the person's rules.

## Sub-features

- `prompt-environment` gives Main and the Executor a generated environment section (instance name, directories, models, and the time zone when `timeZone` is set; runs copy the dev config's `Asia/Seoul`) with no file at all.
- `prompt-main` appends `bot/AGENTS.md` to Main's prompt.
- `prompt-executor` appends `agent/AGENTS.md` and each project's `AGENTS.md` to the Executor's prompt.
- `prompt-restart` re-applies a changed file to Main's stored prompt when Pivot restarts.
- `prompt-cap` stops startup, naming the file, when a file is over 16,000 characters.

## How to get to it (user POV)

- Put Main's rules in `$PIVOT_HOME/bot/AGENTS.md` and the Executors' in `$PIVOT_HOME/agent/AGENTS.md`, list project directories under `prompts.projects` in `config.json` (the older key `instructions.projects` still works), and restart.
- Ask Pivot in the channel which instance it is. Ask it for work that leaves a file.

## Driving it with verify-pivot scripts

Preconditions:

- Baseline from `README.md`, but launch with the fixture: `PIVOT_VERIFY_PROMPTS=$PWD/.agents/skills/verify-pivot/fixtures/prompts $S/launch.sh` (the older variable `PIVOT_VERIFY_INSTRUCTIONS` still works). It copies the fixture's `bot/AGENTS.md` and `agent/AGENTS.md` into the run and points `prompts.projects` at a copy of `fixtures/prompts/project`. Each file carries canary words that prove which file reached which role.

- **Composition.** Print what each role would get. Run `RUN=$(readlink ~/.pivot-dev/verify/current); PIVOT_HOME=$RUN/pivot PIVOT_CONFIG=$RUN/config.json npm run prompts -w @pivot/host` (`npm run instructions` still prints the same output). Keep it as evidence: redirect it to `$RUN/evidence/prompts-cli.txt`. The output has `== files ==`, `== main ==`, `== executor ==` and `== executor skills ==` (that block lists the skills entry's names and paths; the entry now serves Main too, and its section renders in any conversation holding `read` or `bash`); assert canaries inside the block you mean, not in the whole file. The `== main ==` block has the environment section naming `pivot-verify`, `SOUL-CANARY-7f3a` and `MAIN-CANARY-d812` (both paragraphs of `bot/AGENTS.md`), and nothing from `agent/AGENTS.md` or the project. The `== executor ==` block has the environment section, `EXEC-CANARY-5b21`, the project rules quoted with `> `, and neither `SOUL-CANARY` nor `MAIN-CANARY`.
- **Main.** Run `Q=$($S/say.sh "Which Pivot instance are you?")`, then wait in the channel: `$S/wait-for.sh 1567571108138319872 . --after "$Q" --timeout 180` (there is no thread). Pivot's reply names `pivot-verify` (generated, from no file), contains `MAIN-CANARY-d812` and `SOUL-CANARY-7f3a` (both from `bot/AGENTS.md`).
- **Executor.** Run the ask, start-line and result steps of `new-ticket.md`, then `$S/stop.sh`. `evidence/work/<TICKET>/` holds `hello.txt` and also `executor-canary.txt` (`EXEC-CANARY-5b21`, from `agent/AGENTS.md`) and `project-canary.txt` (`PROJ-CANARY-9c04`, from the project's `AGENTS.md`). The files are the proof, not the result text.
- **Restart.** Add a new word to `$RUN/pivot/bot/AGENTS.md`, then `$S/crash.sh` and `$S/launch.sh --restart`. Read Main's stored prompt from the **first** conversation the run created (Main is conversation 1): `sqlite3 "$RUN/pivot/bot/state/pivot.sqlite" "select r.content from document_revisions r join documents d on d.id = r.document_id where d.kind = '\"pi.agent\"' and d.scope_kind = 'conversation' and d.owner_id = 1 order by r.seq desc limit 1" | grep -c '<new word>'` prints 1. Revision numbers are per document, so a query that only orders by `r.seq` mixes every Ticket's agent document, and a `record like '%\"conversationId\":1%'` filter also matches conversations 10-19 and 100 up; and the reply is no proof by itself — a model can answer without repeating the new line (run `20261110-104850` did, while the stored revision did carry it).
- **Cap.** Write 16,001 characters into `$RUN/pivot/bot/AGENTS.md`, run `PIVOT_HOME=$RUN/pivot PIVOT_CONFIG=$RUN/config.json npm run check-config -w @pivot/host`, and restore the file. One `FAIL` line names the file and the cap, exit code is 78, and no file content is printed.
- **Proof.** `$S/transcript.sh 1567571108138319872 prompts`, `$S/transcript.sh "$MID" prompts-ticket`, `$S/spans.sh`, `$S/stop.sh`; keep `prompts-cli.txt` (the composition output) and the cap's `check-config` output in `evidence/`.

## Gotchas

- The fixtures' headings (`# From SOUL.md`, `# From MAIN.md`, `# From EXECUTOR.md`) are what `npm run migrate -w @pivot/host` writes when it merges the old files; they are content, not a leftover.
- The Executor writes `executor-canary.txt` and `project-canary.txt` **where it chose to work**. A model that writes absolute paths elsewhere still proves the layer reached it (it knew the words), but the work-directory check fails; report the drive as failed rather than calling the layer unproven.
- A changed `bot/AGENTS.md` reaches Main's stored prompt at once, but a model with a long history keeps imitating its own earlier replies. In run `20261109-011436` Main kept ending with the old marker after two edits, while the stored prompt held the new text. Assert the stored revision, and use a new canary word rather than a changed format when you test behaviour.
- A Ticket keeps the prompt it started with. A retry that switches the Ticket to another Executor creates a new conversation with the running process's prompt. Not driven yet.
- The Executor's result text may mention the canary files. Check the files in `evidence/work/`, not the wording.
- The standing dev instance's `prompts.projects` (its file still uses the older `instructions.projects`) is dropped by `launch.sh` (the run has only the fixture's layers), so a run never reads the repo's own `AGENTS.md` unless you seed it.
- `check-config` prints file names and character counts only. `npm run prompts` prints the contents, so keep its output out of shared channels if the files hold anything private.
