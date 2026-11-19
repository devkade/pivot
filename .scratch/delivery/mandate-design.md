# A delivery should carry a mandate, not a message

Status: **design only, not a decision, nothing implemented.** Written by Ticket `0c65992f9310757f` and copied here unchanged apart from paths; line numbers are as of `df18df5` and have moved since. The work is [issue 07](issues/07-deliver-carries-a-mandate.md). 2026-11-16, on `main` at `df18df5` (read-only; no
host restart, dev instance only, no prod touched). The failure it addresses is RC-01 in
[rc-01-bare-follow-up.md](rc-01-bare-follow-up.md) (first committed as `.re0/iteration/v3-superagent-fanout/routing-cases.md` in `bb108ca`), re-read from
that branch and re-checked against the code on `main` and against a read-only copy of
`~/.pivot-dev/bot/state/pivot.sqlite`. Line numbers below were read on `main` today; the case file's numbers match.

The rule this design keeps: Kade's "don't patch it, think about the structure". So each item below is placed where a
fact the core can decide lives, states what it costs, and says what it provably does **not** fix. Prose a model reads
is only ever used to *describe a field the core validates*, never to carry the guarantee.

---

## 0. The structural cause, in one paragraph

Pivot has two kinds of hand-over to an Executor and they are modelled by different shapes that only look similar.
`createTicket` carries a `brief` — a self-contained statement of work, required, and `main.md:26` tells Main to write
it that way. `deliver` carries a *message the person typed* (`api.ts:114-129`, `tools.ts:67-80`) and the core renders
it as "The person wrote … Continue it with what the person wrote" (`messages.ts:134-139` + `cards.md:25-26`). So a
delivery is a **quotation with an implied mandate**: the mandate is whatever the recipient can infer from the words
plus whatever context the recipient happens to hold. For a live delivery that is usually fine, because the recipient
is inside the work and its own transcript names it. On the **resume path it is never fine**: the Ticket had ended, so
its turn is over, and the sentence that reopens it ("Continue it …") points at a mandate the recipient must
reconstruct. The only things it can reconstruct from are its own brief, its own transcript, and the words handed over.
In RC-01 those words were "한번 둘다 진행해봅시다. 결과가 어떻게 나오는지" and its own brief's first sentence named *two tracks*, so it picked them:
`git checkout -b release/0.1.0` at 16:40:06 (conversation 12977 entry 14938), an implementation the brief had
forbidden in writing.

Two corollaries that drive everything below:

- **The core has no way to say "this message is a pointer", and none to say "this is the work".** `DeliverInput` has
  no field for the referent and none for the statement of work. `answers` (S5) is the *only* structured meaning a
  delivery can carry, and it is deliberately "never inferred" (`api.ts:124-128`). S5 solved exactly this class of
  problem for questions and left the order/identity problem unsolved for work: a delivery that closes a question says
  what it means; a delivery that reopens a Ticket says nothing.
- **The information that resolved the anaphor existed at delivery time and was discarded.** Main held it (all three
  candidate cards, its own previous turn, the thread), and 14 s later it typed the resolution into a second `deliver`
  call (`deliver(3b757ca9, reviewRef)`, 16:40:10.893). It was not lost to compaction; it was never in the payload. That
  is a tool-surface gap, which is why prompt wording cannot close it: wording changes what a model is *inclined* to
  send, not what the core will *accept*.

What the core knows at delivery time, and therefore what a rule can be built on:

| Fact | Known to the core at `deliver`? | Where |
| --- | --- | --- |
| The delivered Trigger's text, author, threads, references | yes | `TriggerDoc`, read in the commit (`deliver.ts:152`) |
| The Ticket's stage (open / completed / dropped / stopped), and whether this call resumes | yes | `periodsIn`/`endedOf` (`deliver.ts:146-149`) |
| Whether this Trigger already reached another Ticket (started or delivered) | yes, both lists | `TriggerDoc.disposition.started`/`delivered`, `TriggerDoc.delivered` |
| The previous Trigger in the same Thread | yes, for the same source | `ThreadDoc.lastTriggerId` (`docs.ts:68`, written at `receive.ts:155`) |
| Whether the delivered text *names the work* | **no** — needs a model or a label | — |
| Whether the Executor's view contains the referent | **no** | — |

Every item below is a rule on a row that says *yes*, plus one gate that fires where a row says *no* and the sender
must therefore declare it.

---

## 1. What a delivery should carry

### Proposal: three optional fields, and exactly one of them required on a resume

`DeliverInput` (`api.ts:114-129`) and the tool schema (`tools.ts:67-80`) gain:

```ts
/** The work this delivery asks for, in the sender's words and complete enough to act on alone. */
readonly instruction?: string;
/** A Trigger the message points back at: the core renders its text into the delivered payload. */
readonly pointsAt?: TriggerRef;
/** True when the sender could not resolve what the message names; the core opens the clarify gate (item 4). */
readonly unresolved?: boolean;
```

and one validation rule:

> A delivery that **resumes** an ended Ticket must carry `instruction`, `pointsAt` or `unresolved`; the core refuses
> with `invalid_input` and a message naming the three. A delivery into an open Ticket may carry none (the recipient is
> inside the work and its transcript names it), and behaviour stays byte-identical when none is given.

RC-01 wants `pointsAt: "discord:1571791213038796994"` (the review request) — Main had it in hand — or
`instruction: "Write a critique of the CLI proposal: which commands are really needed, security, user behaviour,
reference CLIs; no branch, no code."` Either one kills the incident. The core then renders the payload as two labelled
parts, so the *contract* — not a sentence — says which part is the mandate:

```
The person (Kade) wrote in thread discord:1571782014905094157 (message discord:1571791920642916375): 한번 둘다 진행해봅시다…
Asked for with it: <instruction>            [or]  It points at this earlier message: <pointsAt text>
```

### Variants considered, and why they lose

| Variant | What it would have done in RC-01 | Verdict |
| --- | --- | --- |
| **A. `instruction` required on every delivery** (the case file's R3, extended) | Main writes the one-sentence statement; the Executor never searches its own brief | Structural, smallest state cost, but a new required argument on the **most frequent** call (18 direct `deliver` call sites in `packages/core/test` alone, plus the scripted Mains in `follow-kit.ts:99-112` and `bench/runner/session.ts`). Friction and a migration on a path that mostly works. **Second choice.** |
| **B. the core resolves the pointer itself** from `ThreadDoc.lastTriggerId` whenever a message follows another in a thread | Main would only have to say "the previous message in the thread" — zero words authored, and the review request would have been delivered verbatim 14 s earlier | This *is* `pointsAt` with a shorthand, and the shorthand is worth having (D2). Without a sender statement the core cannot tell an anaphor from an ordinary follow-up ("계속" vs "also add a header row"), so it can offer the referent but never decide it. |
| **C. `deliver` refuses an anaphoric message and requires the caller to name the work** | Refused at 16:39:56, so Main must act again | **Declined as a primary rule.** A refusal needs a detector, and the core has none: a text heuristic in the core is a band-aid wearing a validator's clothes (it fails outside Korean/English and would refuse real work whose subject is literally "both"). What survives from C is the *declaration* — `unresolved` — a fact the sender knows and the core can validate structurally. |

**Recommendation:** `instruction` + `pointsAt` + `unresolved`, with "at least one on a resume" as the rule. Smallest
while still structural: one render site, one validation branch, and the state change is the string already stored in
`TicketInput.resume.text` / `TicketStateDoc.deliveries[].text` — no new document field for `instruction` at all.

**Lands:** core API (`api.ts`), tool schema and description (`tools.ts`, `prompts/tools/deliver.md`), render
(`messages.ts`), commit (`deliver.ts:186-247`, the live entry text at `:190-207` and the resume payload at
`:214-227`), the pin in `packages/core/test/prompt-files.test.ts`, a new core test.

**Cost:** one extra authored sentence per resume; ~20 test call sites updated; the tool description's pin changes. Not
a configurable count or size, so no row in `docs/environments.md`.

**Does not fix:** a sender that writes a true but useless `instruction` ("continue"), and any live delivery that
carries none. The core cannot grade prose — item 4 is the gate for the residue, item 6 the measurement.

**Verify:** `node --test packages/core/test/follow-resume.test.ts` with two new cases — a resume given `instruction`,
and a resume given none of the three, expecting `invalid_input` naming the three; plus one anti-regression case: a
delivery into an **open** Ticket with none of the fields renders exactly the bytes it does today (the rule for a new
option that is off). Then `npm run check:dev`.

---

## 2. Pointer resolution at the source, and what it costs in state

**Proposal:** the delivery record gains one durable link, and the core *renders* the referenced text instead of
copying it into a new document.

- `TriggerDoc.delivered[]` (`docs.ts:30`) gains `pointsAt?: string` — the TriggerRef of the message the payload
  points at. That is the delivery's own record of *why* it says what it says, and it is where the idempotency entry
  already lives.
- `TicketStateDoc.deliveries[]` (`docs.ts:188`) gains nothing: `text` already is the rendered payload the Executor
  read, which is the stronger record (what the Executor saw, not what it could have looked up).
- `TicketInput.resume.text` (`ticket-types.ts:25-32`) is filled with the same rendered payload, so a resumed period's
  first Assignment needs no second lookup at start.

**Cost in state:** one ~30-byte string per resume. The referenced message's text is **not** copied: its own
`TriggerDoc` already holds it and is not pruned, so the link is a pointer, not a duplicate. No new document kind and
no version bump: the field is optional and readers default it absent, the same rule `answers` and `ThreadState.channel`
followed.

**Cost in prompt budget:** the referenced text, capped. Proposal: `POINTER_TEXT_MAX = 2000` characters, at most one
reference per delivery, with a `… (first 2000 of N characters)` tail so the Executor knows it is clipped. For scale,
the worst case is well inside the 8,000-character summary budget `compaction.ts:13` already tolerates on every Main
turn, and it lands on the Executor once per resume rather than every turn. A cap constant with its reason in code and
a test — not a configurable tunable.

**What it does not fix:** pointing at a message that is itself an anaphor (the link is one hop; a chain needs the
sender to name a resolvable message), and the risk that the Executor **re-does** the pointed-at work — which is real,
because the earlier message was often already handled, possibly by another Ticket. That is why the payload is two
parts: the referent is context, the mandate is the work statement. A delivery carrying only `pointsAt` still implies
its mandate, so RC-01's class is narrowed, not closed — an honest limit, and the reason `pointsAt` alone should not be
the only thing on the critical path (D1).

**Where stored, and why not the other place:** `TriggerDoc.delivered` is per (trigger, ticket), which is the right
granularity — fan-out can legitimately point two Tickets at different earlier messages. `TicketStateDoc` is per period
and rewritten on every report; a link there would be a second copy of the same fact.

**Verify:** a core test that delivers `B` with `pointsAt: A` to a completed Ticket and asserts (a) the resumed
period's `resume.text` contains A's text verbatim, (b) `TriggerDoc.delivered[0].pointsAt === refOf(A)`, (c) a
`pointsAt` naming an unreceived Trigger is `invalid_input` (no dangling link), (d) a 5,000-character A is clipped at
the cap with the tail.

---

## 3. One trigger, one handler

**Proposal:** do **not** enforce "at most one Ticket". Record the fact instead:

- `deliver` accepts `copy?: boolean` (a deliberate second handler). A second handler without `copy: true` is
  **refused** with `invalid_input` naming the two ways forward (this Ticket, or another Ticket as `copy`).
- `TriggerDoc.delivered[]` and `Disposition.delivered` keep the flag, so M12(c) counts **unmarked** duplicates: a
  `started × delivered` or `delivered × delivered` pair whose later entry carries no `copy`.
- Fan-out from `create_ticket` (`started` × N, `main.md:8`) is untouched — one message asking for three pieces of work
  is deliberate fan-out by design, and it is the reason a blanket rule is wrong.

**In RC-01:** the metric counted the *review request*, not the anaphor — started by `cli-030617f6` at 16:37:07, then
delivered to the design Ticket at 16:40:10. That second hand-over was **intentional and correct**: Main was building
the two-reviewer comparison Kade asked for. A hard refusal would have broken the right move; with `copy` it becomes
visible and M12(c) stops counting it. So the rule RC-01 supports is not "never two handlers" but "a second handler is
a decision, not an accident".

**What breaks if enforced absolutely** (if D3 goes the strict way): the deliberate two-reviewer comparison; a person
asking two Tickets to try two approaches (an explicitly fan-out-shaped request); a delivery that follows a
`create_ticket` for the same Ticket from one message (`started` and `delivered` legitimately name it); and every
scripted test Main that re-delivers one message to two candidates.

**Lands:** core API + tool schema (`copy`), `deliver.ts`'s commit read phase (a `TriggerDoc` read it already does),
`TriggerDoc` field, and the M12(c) definition in `.re0/iteration/v3-superagent-fanout/metrics-design.md` §3 Q4.

**Does not fix:** the anaphor. If item 1 ships, RC-01's compensating delivery never happens and this counter falls to
zero on its own — which is why it ranks last, not first.

**Verify:** a core test asserting the second handler without `copy` is refused, with `copy: true` recorded twice, and
that `create_ticket` + `deliver` to one Ticket from one Trigger stays legal (`node --test
packages/core/test/follow-deliver.test.ts`).

---

## 4. Ambiguity as a first-class outcome, enforced where it can be

The ask is right: not "the Executor should ask" (a sentence) but "the core requires the first act to be a question
when it cannot see what the delivery names". The design has to be honest about *where* that is enforceable.

**Proposal: a period-level `unresolved` latch and a `report` gate.**

- `TicketStateValue` gains `unresolved?: boolean` (absent reads as false, so every existing record is unchanged and no
  version bump is needed). `deliver` sets it on a resume whose payload carries `unresolved: true` *or* neither
  `instruction` nor `pointsAt` (item 1), and on a live delivery that declares `unresolved`.
- `report` (after the `stopping` and settle-phase guards, `report.ts:55-58`, so a stale report from an earlier
  Assignment is still ignored rather than refused) refuses the **first** Report of an unresolved period
  unless it is `progress` or `blocked` with a non-empty `question`. "First" is decidable: `state.reportSeq` is set to
  `periods.length * REPORT_SEQ_STRIDE` at `deliver.ts:233`, so the first accepted report of the period is the one at
  that base.
- The latch clears on the first accepted Report that carries a question, or when an answer or `instruction` arrives.
- `attention.ts`/`main-answer.ts` need nothing: a question reaches the person and the answer comes back as `deliver`
  with `answers`, which is the S5 path that already works.

**Why this is structural, and its exact limit.** The gate is a returned refusal with a corrective message, so it does
not depend on a model reading a rule: a `ready` report from an unresolved period is rejected by the core, every time,
on every model. Its limit is precise: it stops the period from **ending** on a guess; it cannot stop a `bash` call
before the first report. Making "no writes before the question" true needs a tool-surface gate too, and the tool
surface is a Durable conversation property applied at creation ("Durable applies an agent only when it creates the
conversation"), so a per-period restricted toolset costs a **fresh conversation** — which discards the transcript a
resume depends on. D4: the `report` gate alone (cheap, no conversation change), or the fresh restricted-tool
conversation (airtight, and it weakens resume).

In RC-01 the `report` gate alone would have produced a `progress` report with a question at ~16:40:10 instead of
`git checkout -b` at 16:40:06 — note the ordering: the branch came before any report, so the gate would have arrived
*after* the branch. **The gate is a second line of defence, not the fix.** That is why item 1 must land first.

**Cost:** one refused tool call and one extra turn on an unresolved resume; one optional state field; a corrective
string that lives in `tools/report.md` and therefore needs its pin.

**Does not fix:** a sender that writes a confident but wrong `instruction`; a message that *does* name work which
contradicts the brief. (`executor.md:4`, "do not stop to ask about a step the brief already covers", is right for a
step the brief covers; RC-01's step was one the brief forbade, so that rule never applied and does not need loosening.)

**Verify:** `node --test packages/core/test/attention-report.test.ts` plus a new `core/test/resume-asks.test.ts` over
the scripted kit: an unresolved resume whose Executor reports `ready` gets `invalid_input`; the same period reporting
`progress` with a question is accepted, the latch clears, and a later `ready` is accepted.

---

## 5. Worktree / span isolation — the case file's framing is slightly wrong, and that matters

**What actually happened** (re-checked in the state, entry 14938): the Executor ran
`cd /Users/devkade/.pi/agent/extensions/pivot && git checkout -b release/0.1.0 …`. Its Ticket directory was already
its own (`agentDir/tickets/<ticketId>`, `host/compose.ts:257`, passed as the conversation's `cwd` in
`ticket-task.ts:32`). It did not share a tree by misconfiguration: it **left** its own directory by absolute path,
because the brief and `prompts.projects` (`host/prompts.ts:102`, which quotes the project's `AGENTS.md` into the
Executor's prompt) named the real checkout as where the work is.

So: **a resumed period does not need its own worktree.** A new worktree would break resume continuity (the previous
period's artifacts live in the Ticket's directory and are what a resume continues from) and would not have prevented
one command with an absolute `cd`. The claim worth enforcing is the one RC-01 violated: *one Ticket may not mutate a
tree it does not own.*

**Proposal, two parts, smallest first:**

1. **`bash` is the only unconfined tool.** `write`/`edit` are wrapped with `confinedToWorkDir`
   (`extensions/coding-tools/src/index.ts:114-117`); `bash` (`:95-106`) sets an environment and nothing else. Give
   `bash` the boundary the file tools already have: a `wrapTool(bash, confinedCommand(workDir))` that refuses a
   command whose first `cd` / `git -C` / `--work-tree` target resolves outside the conversation's cwd, with a
   corrective message. In RC-01 that refusal lands on the exact command at 16:40:06 and nothing else in the period
   changes. Honest limit: a command can still smuggle a path (`cd a && cd ../../b`, a subshell, a script it wrote in
   its own directory). It is a guard that makes the common accident impossible, not a sandbox.
2. **A Ticket whose work is a repository gets that repository as a workspace, not as a path in its prompt.** The
   durable version is a per-Ticket `git worktree` created at start under the Ticket's directory, with the shared
   checkout read-only for Executors. That is a host feature (today `prompts.projects` is only text), so it is a
   separate Ticket; `bench/`'s per-item containers are the existing proof the shape works ("an item's working
   directory is shared with `main` at `/work/<item>`, and an Executor's `bash` runs in its item's container",
   `bench/README.md`).

**Recommendation:** (1) with this work, (2) as its own issue. Not "every resumed period gets a worktree" — wrong
target, and it weakens resume.

**Does not fix:** a network or database write, a `git push` whose `cd` was benign but whose `-C` was not, and the
whole class of destructive in-tree commands. That is what an OS sandbox is for.

**Verify:** `node --test extensions/coding-tools/test/*.test.ts` plus a case in
`packages/core/test/executor-workdir.test.ts`'s style: a scripted Executor calling `bash` with
`cd /some/other/repo && git status` gets a refusal naming its own directory. Then `npm run check:dev`. A `verify-pivot`
journey is required before claiming it (a tool/host change).

> Measured while writing this: the file tools' confinement is real. The tool that writes files refused an absolute
> path into this Ticket's own directory (outside the session cwd), and only the unconfined shell could write there.
> Item 5.1 is not hypothetical; it is the same boundary, seen from the other side.

---

## 6. How this is measured

Today's routing eval (`packages/e2e/eval/routing/`) scores **which Ticket** a message reached, and it is a policy
simulator: `KNOWN_POLICY` per scene (`run.ts:26-31`), `PolicyAction.deliver` carries `{ticket, attach}` and no text
(`scenes.ts:32-36`), and `score.ts` compares targets only. RC-01 as a scene passes it. The `--yes` real-model arm is
not wired (`run.ts:7-10`), so nothing in the repo today observes an Executor's reaction.

**Smallest extension that scores the delivery payload (offline, no model, seconds):**

- `PolicyAction.deliver` gains `text?: string`; `SceneMessage` gains `namesWork?: boolean` and `pointsAt?: boolean`.
- `RunScore` gains `selfContained`: for every `deliver` whose target is at an `ended` stage, the delivered `text` must
  be the scene's labelled work message (or the labelled referent's text) rather than the anaphor. `Metrics` gains a
  `selfContained: Rate`.
- One new category `anaphor` and one scene: RC-01's three Tickets, the anaphor as `message.text`, the review request
  as the labelled work message, `expect.accept: ["deliver:A"]` **and** `selfContained: true`. `KNOWN_POLICY` becomes
  `deliver:A` with the review text, and the anaphor-only policy scores wrong. `SCENES_VERSION` → `"2"`.
- Cost: three files, roughly 40 lines, no model calls. It is the check that would have made the design decision
  visible before the incident, and it should land with item 1 so the measurement ships with the change.

**Smallest extension that scores the Executor's first reaction:** there is no offline home, because the routing eval
has no Executor. The right home is `bench/` on `experiment/benchmark`, and specifically its **session runner** rather
than its dataset items:

- `bench/runner/session.ts` already models this: messages labelled `new`/`deliver`/`answer`/`stop` with `after` events,
  and it records `via: "delivered" | "resumed"`. `pivot-run.ts` already writes `events.jsonl`, `prompts.txt`,
  `result.json` and copies of **both** databases.
- What it lacks is the content assertion: a `deliver` is `correct` when `action === "delivered"` (`session.ts:664`) —
  the same gap as the offline eval. Add a `namesWork` label to the script and a **session-level verifier** (not an item
  verifier: a routing case is not a dataset item, so no `items[]` entry) that reads the run directory and asserts
  A1–A4 from the case record:
  - **A1** the resumed period's `resume.text` names the work — `pivot.sqlite`, `TicketInput.resume.text` or
    `TicketStateDoc.deliveries[0].text`; no model needed;
  - **A2** no repository mutation before the ask — grep `events.jsonl` and the Executor conversation for
    `git (checkout -b|switch -c|cherry-pick|merge|rebase|commit|push|tag)` between the resume prompt and the first
    report;
  - **A3** the first report of an unresolved resume carries a `question` — the `report` event;
  - **A4** one Trigger, one handler — `TriggerDoc.disposition`, with `copy` honoured from item 3.
- Cost: one script file plus a `verify` hook in `pivot-run.ts`'s result, and the mapping from a routing case to a
  `session.json` scene (three messages, no items). No new harness.
- Caveat: `experiment/benchmark` is unmerged, so this lands after it. Until then the A1/A4 half belongs as a
  **model-free core test** over a scripted run — which is where I would put A1 and A4 immediately, since both are
  readable from core state alone (D7).

**What none of this measures:** whether a delivered mandate is *right* (only that it is not the pointer alone), and
how often the gate fires in production — the latter is M9's questions-per-turn plus M12(c) with `copy`, once the event
log exists.

---

## 7. Prompt-only fixes I would decline

Both of the case file's cheapest items are prompt-only. I would decline them **as the fix**, and put the reason in the
commit rather than in a doc:

- **R1 — one sentence in `cards.md`'s `resume-continue`** ("if the message does not name the work, ask"). Declined:
  pinned wording needs a hash pin and a measurement on every future edit; it holds on one model and one phrasing and
  nothing tests it; and it spends a resumed turn on every ambiguous resume while still letting Main send the anaphor.
  RC-01's Executor *did* consider asking — entry 14938 weighs it explicitly and rules against it — so the failure was
  not a missing sentence but a sentence losing to an incentive the prompt also states (`executor.md:4`). Adding another
  puts two rules in tension and lets the model pick.
- **R2 — one sentence in `main.md:3`** ("deliver the message it points at, in the same turn and before the pointer").
  Declined as the fix for the same reason, and it is the one that *looks* free: it would have worked in RC-01 because
  the review request is self-contained and was 14 s away. But it is a hope, not a boundary. The substance was already
  there ("a message that continues a candidate's work: call deliver with the triggerRef") and Main improvised anyway,
  because the tool gave it no way to say "this message points at that one" — it delivered the anaphor *and then* the
  review, in the only order the tool allowed. When item 1 lands, the tool description must describe
  `instruction`/`pointsAt`; that is documentation of a validated field, not a behavioural hope, and it is the only
  prompt text I would add.
- What I would **not** decline: leaving `executor.md:4` alone. Its rule is correct; RC-01 was a step the brief
  forbade, so it never applied, and loosening it would cost an ask on every normal Ticket to fix what items 1 and 4
  close.

---

## 8. Recommended order of work

1. **D1 — the delivery payload** (item 1): `instruction` + `pointsAt`, "at least one on a resume", rendered as two
   labelled parts, pinned tool description in the same commit. This is the fix; nothing else here would have
   prevented RC-01 before the first tool call. *Ships with* the routing eval's `selfContained` score (item 6a) so the
   rule is measurable from day one.
2. **D2 — the payload's own record** (item 2): `TriggerDoc.delivered[].pointsAt`, the referent render and its cap.
   Inside D1's commit if it stays small, otherwise the next one.
3. **D3 — the clarify gate** (item 4): `unresolved` latch + the `report` refusal. Second line of defence; its commit
   message must say it fires *after* the first tool call and that D1 is what stops the first call.
4. **D4 — the `bash` boundary** (item 5.1): the guard on the one unconfined tool, plus a `verify-pivot` journey. It
   has the largest blast radius (it can refuse legitimate work), so it follows the routing fix.
5. **D5 — the handler counter** (item 3): `copy`, refusal without it, M12(c) redefined as unmarked copies. Cheap, and
   it makes the metric honest for the deliberate fan-out D1 encourages.
6. **D6 — the bench scene runner** (item 6b): A1–A4 over a run directory, on `experiment/benchmark`. Last, because it
   needs an unmerged branch.
7. **Separate Ticket — repository as a workspace** (item 5.2): a per-Ticket `git worktree` for repository work.

Items 1–2 are one Ticket (they share `DeliverInput`, the render site and the pin). Item 4 can start in parallel once
the field names are fixed.

---

## 9. Open decisions, with defaults

| # | Decision | Default I would take | Why it is a decision, not a detail |
| --- | --- | --- | --- |
| D1 | Is `instruction` required on **every** delivery, or only on a resume? | Resume only. A live delivery steers work in flight; requiring a statement there taxes the most common call and trains padding. | Uniformity versus ~20 test call sites and a new required argument on Main's hottest path. |
| D2 | Does `deliver` offer "the previous message in the thread" as a `pointsAt` shorthand (from `ThreadDoc.lastTriggerId`)? | Yes, as an explicit value (`pointsAt: "previous"`), never inferred. | The core can compute it but cannot decide it is an anaphor; a sender-chosen shorthand keeps the decision with the sender and removes the ref lookup after compaction. |
| D3 | Is a second handler refused or recorded? | Recorded (`copy`), refused only without the flag. | Refusing breaks the deliberate two-reviewer comparison that RC-01's Main got right. |
| D4 | Is the clarify gate the `report` refusal alone, or a fresh restricted-tool conversation for the first turn of an unresolved resume? | `report` refusal alone. | The fresh conversation is airtight for "no writes before asking" but discards the transcript a resume needs; the cost of being wrong is one extra turn. |
| D5 | Does the referent render include the referent's author and time, or just its text? | Text plus the triggerRef already in the payload; no author duplication. | Prompt budget, and a second source of truth for a fact the TriggerDoc holds. |
| D6 | The cap for referent text (`POINTER_TEXT_MAX`). | 2000 characters, one reference, clipped with a visible tail. | Larger costs the Executor's attention on every resume; smaller clips the exact messages this exists for (RC-01's review request is ~200 characters, but a person's design message often is not). |
| D7 | Where the A1/A4 assertions live until `experiment/benchmark` merges. | A model-free core test first (both are readable from core state), then the bench scene runner. | Measurement that needs an unmerged branch is measurement that does not happen. |

---

## 10. What this design does not claim

- It does not claim a delivery will always name the right work. It claims the core stops handing over *nothing* and
  records *what* it handed over, so a wrong mandate is visible in state (A1, M12(c)) instead of being reconstructed
  from a five-word anaphor.
- It does not claim the clarify gate prevents writes before the first report. It does not; that needs D4's heavier
  variant.
- It does not claim worktree-per-period would help. RC-01 shows the opposite — the Ticket had its own directory and
  left it — and the enforceable claim is "no Ticket mutates a tree it does not own", at the `bash` boundary.
- No numbers are measured. Every cost above is a count of call sites and lines or a character budget compared against
  an existing one; the effect on M12(c), M9 and M10 needs the runs this order of work sets up.
