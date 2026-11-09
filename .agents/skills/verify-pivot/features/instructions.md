# Instruction layers

The operator sets what Main and the Executor start with through files in the instance's `bot/` directory and the generated environment section ([ADR 0013](../../../../docs/adr/0013-instructions-are-ordered-layers-and-the-core-layer-is-never-replaced.md)). A person sees it as Pivot knowing which instance it is and following the operator's rules.

## Sub-features

- `instr-environment` gives Main and the Executor a generated environment section (instance name, directories, models) with no file at all.
- `instr-main` appends `SOUL.md` and `MAIN.md` to Main's instructions.
- `instr-executor` appends `SOUL.md`, `EXECUTOR.md` and each project's `AGENTS.md` to the Executor's instructions.
- `instr-restart` re-applies a changed file to Main's stored instructions when Pivot restarts.
- `instr-cap` stops startup, naming the file, when a file is over 16,000 characters.

## How to get to it (user POV)

- Put `SOUL.md`, `MAIN.md`, `EXECUTOR.md` in `$PIVOT_HOME/bot/`, list project directories under `instructions.projects` in `config.json`, and restart.
- Ask Pivot in the channel which instance it is. Ask it for work that leaves a file.

## Driving it with verify-pivot scripts

Preconditions:

- Baseline from `README.md`, but launch with the fixture: `PIVOT_VERIFY_INSTRUCTIONS=$PWD/.agents/skills/verify-pivot/fixtures/instructions $S/launch.sh`. It copies the fixture's `SOUL.md`, `MAIN.md`, `EXECUTOR.md` into the run's `bot/` and points `instructions.projects` at a copy of `fixtures/instructions/project`. Each file carries one canary word that proves which layer reached which role.

- **Composition.** Print what each role would get. Run `RUN=$(readlink ~/.pivot-dev/verify/current); PIVOT_HOME=$RUN/pivot PIVOT_CONFIG=$RUN/config.json npm run instructions -w @pivot/host`. The `== main ==` block has the environment section naming `pivot-verify`, `SOUL-CANARY-7f3a` and `MAIN-CANARY-d812`, and nothing from `EXECUTOR.md` or the project. The `== executor ==` block has the environment section, `SOUL-CANARY-7f3a`, `EXEC-CANARY-5b21` and the project rules quoted with `> `, and no `MAIN-CANARY`.
- **Main.** Run `Q=$($S/say.sh "Which Pivot instance are you?")`, wait about 40 s, then `node $S/messages.ts 1567571108138319872 2`. Pivot's reply to `$Q` names `pivot-verify` (generated, from no file), contains `MAIN-CANARY-d812` (`MAIN.md`) and `SOUL-CANARY-7f3a` (`SOUL.md`).
- **Executor.** Run the ask, ack and result steps of `new-ticket.md`, then `$S/stop.sh`. `evidence/work/<TICKET>/` holds `hello.txt` and also `executor-canary.txt` (`EXEC-CANARY-5b21`, from `EXECUTOR.md`) and `project-canary.txt` (`PROJ-CANARY-9c04`, from the project's `AGENTS.md`). The files are the proof, not the result text.
- **Restart.** Edit `$RUN/pivot/bot/SOUL.md`, then `$S/crash.sh` and `$S/launch.sh --restart`. Read the stored Main instructions: `sqlite3 $RUN/pivot/bot/pivot.sqlite "select r.seq,(r.content like '%<new word>%') from document_revisions r join documents d on d.id=r.document_id where d.kind like '%pi.agent%' order by r.seq desc limit 3"`. The newest `pi.agent` revision of Main carries the new word and an older one carries the old word.
- **Cap.** Write 16,001 characters into `$RUN/pivot/bot/SOUL.md`, run `PIVOT_HOME=$RUN/pivot PIVOT_CONFIG=$RUN/config.json npm run check-config -w @pivot/host`, and restore the file. One `FAIL` line names the file and the cap, exit code is 78, and no file content is printed.
- **Proof.** `$S/transcript.sh`, `$S/spans.sh`, `$S/stop.sh`; keep `instructions-cli.txt` (the composition output) in `evidence/`.

## Gotchas

- A changed `SOUL.md` reaches Main's stored instructions at once, but a model with a long history keeps imitating its own earlier replies. In run `20261109-011436` Main kept ending with the old marker after two edits, while the stored instructions held the new text. Assert the stored revision, and use a new canary word rather than a changed format when you test behaviour.
- A Ticket keeps the instructions it started with. A retry that switches the Ticket to another Executor creates a new conversation with the running process's instructions (ADR 0013). Not driven yet.
- The Executor's result text may mention the canary files. Check the files in `evidence/work/`, not the wording.
- The standing dev instance's `instructions.projects` is dropped by `launch.sh` (the run has only the fixture's layers), so a run never reads the repo's own `AGENTS.md` unless you seed it.
- `check-config` prints file names and character counts only. `npm run instructions` prints the contents, so keep its output out of shared channels if the files hold anything private.
