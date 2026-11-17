# One executor contract a conversation and a pane driver both satisfy

Status: resolved
Type: task
Blocked by: 02

`ExecutorContext.workDir` for every Executor, named only through `TicketPath`; `Evidence` required where a Report enters;
`lastProgressAt` moved by accepted progress reports; `maxSessions` as a count whose refusal is a `failed` Report;
`claim.json` as the only durable memory an external Executor gets; `reconcile(openTickets, workDirOf)` so a killed
generation that never ran `stop` still leaves the pane dead. `stop`'s proof stays in the contract test (the core's
best-effort swallow is named, not changed).

## Done when

The executor contract suite covers the new members; a fake pane driver proves re-attach after a restart, no injection into
a busy pane, a claim that carries evidence, and a proven dead pane after `stop`.

## Verified, and one residual (2026-11-12)

Merged and deployed (`2226998`). Executor contract suite covers the new members; the full e2e is 595/595; the SIGKILL
cascade that exposed the async turn between the stop guard and `start` is fixed (`mkdirSync`).

`verify-pivot` run `20261112-172741` shows P7 half done: the core made `agent/tickets/<id>` and the profile's cwd is
that directory, yet the built-in Executor still wrote `hello.txt` into `agent/tickets/` (the work root). So `workDir`
exists and is the session's cwd, but nothing stops a model that names an absolute path through `bash`, and the
environment text it reads does not name the Ticket's own directory. Confinement covers `write`/`edit` only. Left open:
name the Ticket's directory in the text the Executor reads, and decide whether `bash` is confined at all.

## The residual, closed (2026-11-12, this pass)

Read `transcript-p2.json` and `state/pivot.sqlite`'s `entries` table for run `20261112-172741`. The model's own `bash`
call was `cd /.../pivot/agent/tickets && printf 'hi' > hello.txt`: it `cd`'d there on purpose, because the Main
Session's brief (itself built from the `prompts.ts` environment layer) and the Executor's own system prompt both carry
one line, `Its Executor work directory is <workRoot>`, naming the shared root every Ticket's directory sits under, not
this Ticket's own directory. That layer is composed once at host startup (`loadPrompts`/`loadPromptsFromConfig`,
`main.ts`), before any Ticket exists, so it cannot name a per-Ticket path; nothing downstream of it ever did either.

Fix: `ticket-task.ts`'s `agentChangeFor`, the one place per Assignment that already has `profile.workDir` (every
Executor profile carries it per the contract above), now appends a line naming it between the profile's own prompt and
the host's suffix: `Your Ticket's work directory is <workDir>. <card instructions>` (`messages.ts#workDirText`,
`prompts/cards.md#work-dir`). This reaches both shapes: the built-in Executor and any external (pane-driver) Executor,
since both go through the same `agentChangeFor`. The text is dynamic (one path per Ticket) so it is not one of the
hash-pinned static prompts; the rendered sentence itself is pinned in `prompt-files.test.ts` (`CARD_PINS.workDir`) so a
wording change there is still a visible, intended edit.

`bash` decision: it has no path argument, so `confinedToWorkDir`'s check (which only wraps `write`/`edit`) cannot apply
to it; a `cd ../../x` or an absolute `cat` defeats any path check anyway. What it already gets, unconditionally, is a
cwd of the Ticket's own directory, set once per Assignment through `cwd: profile.workDir` in the same `agentChangeFor`
call and mapped to a real directory by `workDirEnv`. That was already true before this fix; it was simply never told to
the model as the *correct* place, so a model that explicitly `cd`'d elsewhere (as this one did, to the work root named
in its prompt) still landed outside its Ticket. `bash` stays unconfined past its starting cwd: no change proposed here,
since a path-based guard cannot cover a shell.

Tests: `packages/core/test/executor-workdir.test.ts` adds "the built-in Executor's bash tool starts in the Ticket's own
directory, not the shared work root" (fails before this commit only in intent, since cwd already worked; it documents
and locks the existing guarantee bash gets). `packages/core/test/prompt-suffix.test.ts`'s two existing tests now assert
the Executor's stored instructions include `workDirText(...)`, which they did not before this fix (they asserted the
byte-for-byte static prompt, with no Ticket directory named anywhere) — this is the test that fails before the fix and
passes after, at the level the defect lived: the text the Executor reads. `prompt-files.test.ts` gained the `workDir`
card pin and its section count moved from eleven to twelve.
