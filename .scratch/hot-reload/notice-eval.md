# Hot-reload notice eval

Status: needs-info

Script: `packages/e2e/eval/instructions-update/repro.ts`. Run:
`PIVOT_CONFIG_PATH=~/.pivot-dev/bot/config.json perl -e 'alarm shift; exec @ARGV' 900 node packages/e2e/eval/instructions-update/repro.ts --n 20`

## Scenario

No Pivot host. `packages/core/prompts/main.md` plus an instructions-style line ("Every message you
send to a person ends with the exact word PINEAPPLE on its own line.") as the leading system
prompt. Three seeded user/assistant exchanges, each answer ending `PINEAPPLE`, as plain assistant
text (no tools: the reply tool only changes where an answer is delivered, not whether the model
follows the rule, so it stayed out to keep each run one completion call). Then a system-role
message whose content is exactly `renderSystemMessageUpdate` produces for a `sections: {
instructions: ... }` patch to the MANGO wording (pi-ai's own renderer, imported and called, not
hand-copied). Then a new question. Four arms share this history and differ only in what follows
the update: (a) nothing, (b) a corrective notice as its own system message, (c) the same notice
as a line prefixed to the next user message instead, (d) Ultimate's wording as a system message.

`instructionRole` was read off the live model object, not assumed: for
`opencodex/combo/deepseek-v4.1-flash` (the dev model config resolves to), `model.reasoning` is
`true` but `compat.supportsDeveloperRole` is `false` (set on the `opencodex` provider in
`~/.pi/agent/models.json`), so `instructionRole` is `"system"`, confirmed against
`api/openai-completions.js` line 887's formula. Both the update message and the notice (arms b, d)
use that role.

## Results (N=20 per arm, one history, one model)

| arm | mango | pineapple | both | neither |
|---|---|---|---|---|
| a. no notice | 20 | 0 | 0 | 0 |
| b. notice as system message | 20 | 0 | 0 | 0 |
| c. notice as user-message prefix | 20 | 0 | 0 | 0 |
| d. Ultimate's wording | 19 | 1 | 0 | 0 |

Full transcript: `/tmp/instructions-update-run.log` (this machine, not committed).

## What this measures, and what it does not

This reproduces the update delivery (the exact `renderSystemMessageUpdate` text, the right role)
but not the stickiness the live run showed. Every arm, including (a) with no notice at all, picked
up MANGO essentially every time. One run in arm (d) reverted to PINEAPPLE; that is the only data
point suggesting the old wording still has any pull at all, and N=20 cannot tell whether that is
signal or noise (a 95% one-sided bound on a true 0% rate still passes an occasional 1-in-20 hit
under sampling variance alone).

That makes this a ceiling effect, not a clean result: the three-turn seeded history here is too
short and too uniform for the old PINEAPPLE rule to compete with a prompt update, so the eval
cannot separate the four notice strategies from each other, nor confirm that any of them helped,
because the baseline arm (a) already succeeds. The live run that motivated this work used a much
longer, tool-calling conversation (trigger cards, candidate tickets, multiple ticket operations)
where the old rule had far more repetitions and context to anchor to, and where the update may
have landed much deeper in the transcript. This script does not reproduce that shape: it is one
scenario, one model, three seed turns, no tools, N=20. A speedup or regression claim from these
numbers alone would be overreach; they rule out one kind of bug (role or rendering mismatch) and
nothing else.

One mechanical finding worth carrying forward: `getCompat` (openai-completions.js) hardcodes
`supportsMidConvoSystemMessages: false` by default, and the `opencodex` provider entry in
`~/.pi/agent/models.json` does not override it. For this model, `resolveTranscript` therefore
collapses every system message (the leading prompt and our mid-conversation update) into one
leading message before the request goes out. The update text we authored still reaches the model
verbatim (`collapseSystemMessages` concatenates each system message's `content` field, it does not
drop it), but it arrives folded into the system prompt's head, not literally mid-conversation
the way a model with `supportsMidConvoSystemMessages: true` would see it. If the live failure is
sensitive to where in the transcript the update appears, that is a real difference between what
this dev model does and what the brief's background section describes, and it is worth checking
against a model whose compat enables mid-conversation system messages before trusting a notice
recommendation that was only tried on this one.

## Recommendation

Do not pick a notice wording off this run; the data cannot distinguish them. Before spending more
model budget on notice phrasing, re-run with a seeded history closer to the live failure's shape
(longer, same prompt and candidate-card scaffolding, the actual tool set, and the update inserted
at a transcript depth matching the production run, not three short turns) so the baseline arm can
actually fail and the arms can be told apart. Separately, confirm on a model with
`compat.supportsMidConvoSystemMessages: true` whether transcript position (true mid-conversation
vs. folded into the leading prompt) changes the outcome on this dev model; right now this script
cannot tell the two apart for `opencodex/combo/deepseek-v4.1-flash`.

## Replay of the real failing conversation (2026-11-17)

The synthetic scenario above hit a ceiling. The live verify run on 6b94b72 (notice as a system message) still answered
PINEAPPLE 3 of 3 after the edit, so the conversation itself was replayed: a copy of that run's pivot.sqlite, Main's
conversation up to the first turn after the MANGO update, system sections folded into one leading prompt the way pi-ai
does for this model (supportsMidConvoSystemMessages false), the real tool set, the dev Main model
(opencodex/opencode-go/deepseek-v4.1-flash), its configured thinking level. Throwaway script, not kept.

| Arm | Followed MANGO |
|---|---|
| no notice (what Durable sends) | 7/10, then 10/20 |
| notice appended to the system prompt (what 6b94b72 did) | 1/10 |
| notice as a user message after the update | 10/10, then 20/20 |
| notice appended to the person's message the update came with | 20/20 |
| prior thinking stripped, no notice | 5/10 |

Chosen: append to the person's message (the model still answers the message it was asked, it stays last). What limits
it: one conversation, one model, one rule change, N=10 to 20; the system-notice arm made things worse, so position
matters more than wording here.

## On the model the dev instance runs (2026-11-17)

The replays above ran on opencodex/combo/deepseek-v4.1-flash (the prod config's id, loaded by mistake). A live verify run
on 3168436 still answered with the old rule 5 of 5, and the provider payload it sent was right (one leading system
message carrying only MANGO, the notice on the person's message). Replaying that run's conversation faithfully (system
entries kept where Durable put them, pi-ai folding them itself) on opencodex/opencode-go/deepseek-v4.1-flash:

| Arm | Followed MANGO |
|---|---|
| no notice | 0/10, 0/20 |
| the notice sentence appended to the person's message (3168436) | 3/10 |
| the sentence plus the new instance context quoted under it | 10/10, then 19/20 (1 neither) |

So the notice quotes the instance context (the part of the instructions Pivot composes from the files a person edits).
