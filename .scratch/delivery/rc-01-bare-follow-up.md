# Routing cases: a bare follow-up resumed the wrong referent

Status: **an evidence record, not a decision.** The work it calls for is [issue 07](issues/07-deliver-carries-a-mandate.md); the design is [mandate-design.md](mandate-design.md). Recorded 2026-11-16 on the dev instance `pivot-dev`, reconstructed from a
read-only copy of `~/.pivot-dev/bot/state/pivot.sqlite`. No prompt, source file or Executor changed because of it. The
incident is RC-01; the schema below is what the next case fills in, so a benchmark or a check can read the cases instead
of re-reading this prose.

Read this with [metrics-design.md](../../.re0/iteration/v3-superagent-fanout/metrics-design.md): RC-01 is one labelled specimen of **M12(c)** (the same Trigger
handled by two or more) and of **M9** (context sufficiency: the Executor asked nothing before a large, unrequested
change), and it is the first case where the *routing decision* was right and the *delivered text* was not.

## 1. A case record has these fields

| Field | What goes in it |
| --- | --- |
| `id` | `RC-<n>`, stable; the JSON block in section 6 is the authoritative copy. |
| `thread`, `tickets` | The messenger thread and every Ticket that was a candidate for the message, with its stage at the time. |
| `person_message` | The person's words, verbatim. |
| `referents` | The sets of things the message could point at, per view (Main's, the Executor's), and which view could see which. |
| `expected` / `observed` | The routing and the resulting actions, as tool calls and as state rows. |
| `wrong` | Why the observed behaviour is wrong, in the person's terms. |
| `mechanism` | `file:line` for every sentence that pushed the model the wrong way. |
| `assertions` | What a benchmark asserts, stated so a script can decide it from the run's state. |
| `metrics` | How it scores under the existing metric definitions. |

## 2. RC-01 — "한번 둘다 진행해봅시다" reopened a completed design Ticket and started a release branch

### 2.1 The ids

| Thing | Id |
| --- | --- |
| Thread | `discord:1571782014905094157` |
| `plan-pivot-3b757ca961c76ef8` | The design Ticket, **completed** at the time of the incident (brief: "Kade wants to think through a Pivot CLI and a 0.1.0 release … Analysis only — do not implement, publish, tag or push anything."). Produced `DESIGN-cli-0.1.0.md`. Task 12972, first period; Executor session conversation 12977. |
| `cli-030617f6bad5a9ba` | The reviewer Ticket, **open** (started 16:37:07 from the review request itself). Task 14677. |
| `health-717afe-0585cff9cb22b4f5` | The health-branch merge Ticket, **open**. Task 14340. |
| The message | `discord:1571791920642916375` — "한번 둘다 진행해봅시다. 결과가 어떻게 나오는지" |
| Its TriggerDoc | document 14890, key `20766bf232d9c214`, `disposition.kind = "main-session"`, `candidates = ["3b757ca961c76ef8", "0585cff9cb22b4f5", "030617f6bad5a9ba"]`, `delivered = [{ticketId: "3b757ca961c76ef8", result: "resumed", attached: false}]` |
| The review request | `discord:1571791213038796994` — "cli 구조에서 정말 필요한 것들인지 체크해보세요. 보안적인 부분도 고려하고 유저 동작적인 부분, reference 를 찾아보고 cli 구조들을 찾아보세요. 당장 현재 사용하는 bin 에 있는 command 들을 레퍼런스로 찾아봐도 좋을 듯요". Its TriggerDoc is document 14658, key `838b1fd21a2bc8c8`: `started = ["030617f6bad5a9ba"]` at 16:37:07, then `delivered = [{ticketId: "3b757ca961c76ef8", result: "delivered"}]` at 16:40:10. |
| The resumed period's state | document 14904 (task 14903): `deliveries[0]` is the review request, `at` 16:40:10.893; `deliveries[1]` is the correction, `at` 16:47:57.245. |

### 2.2 The sequence (KST, 2026-11-16)

| Time | Who | What | Where it is recorded |
| --- | --- | --- | --- |
| 16:00:34 | Kade | "pivot cli 및 0.1.0 릴리즈에 대해 생각해봅시다 …" starts `plan-pivot-3b757ca9` | TriggerDoc 12930; task 12972 |
| 16:32:25 | Kade | "merge 하자" starts `health-717afe-0585cff9` | TriggerDoc 14325; task 14340 |
| 16:37:07 | Kade | the review request starts `cli-030617f6bad5a9ba` | TriggerDoc 14658 → `started` |
| 16:39:11 | Kade | "plan-pivot-3b757ca961c76ef8 의 맥락을 같이 사용하는게 낫지 않은가요?" Main answers with two options and asks "진행할까요?" | TriggerDoc 14863; conversation 1 entry 14867 |
| 16:39:56.593 | Kade | "한번 둘다 진행해봅시다. 결과가 어떻게 나오는지" | TriggerDoc 14890 |
| 16:39:56.643 | Main | `deliver(ticketId: 3b757ca961c76ef8, triggerRef: "discord:1571791920642916375")` | conversation 1 entry 14900 |
| 16:40:05.450 | Executor | resume prompt reaches the session: the bare message plus "Continue it with what the person wrote" | conversation 12977 entry 14907 |
| 16:40:06.359 | Executor | reads "둘다" as the proposal's two halves; `git checkout -b release/0.1.0` and `git cherry-pick ba838b8 d8c88e1 4159480 df18df5` | conversation 12977 entry 14938 |
| 16:40:10.893 | Main | `deliver(3b757ca961c76ef8, "discord:1571791213038796994")` — the review request, sent to make up for the thin message | conversation 1 entry 14917; state 14904 |
| 16:40:11.789 | Main | tells Kade "둘 다 진행하게 했어요 … 같은 요청(명령 필요성, 보안, 참조 CLI 비교)을 두 쪽에 넘겼으니 결과를 비교해서 같이 전달할게요" | conversation 1 entry 14924 |
| 16:40:29 | Executor | heartbeat: "Creating the release branch — Reading "둘다" as the proposal's two halves: build the `pivot` CLI, and prepare 0.1.0. Starting a release/0.1.0 branch and cherry-picking the health-branch fixes." | state 14904 `latestReport` |
| 16:40:34.070 | Executor | the review request finally reaches the session (4 s after its commit, because the session was busy) and is read as "before building, critique", after the branch already existed | conversation 12977 entries 14952, 14970 |
| 16:43:19 | Executor | writes `CLI-review.md` in its own Ticket directory — the review the person asked for *is* done | entry 15096 |
| 16:44:21 → 16:46:51 | Executor | keeps its own turn-A plan alive ("Now implement v2 on the branch") and implements the review's first slice in the shared checkout: `state/server.json` discovery, a `POST /api/tickets/<id>/stop` route, a version in the server identity, and the e2e fixtures | entries 15088–15162 |
| 16:47:49.997 | Kade | "중단하고 설계 검토하라는 말임" | TriggerDoc 15178 |
| 16:47:57 → 16:48:06 | Main → Executor | delivered, then read: "stop implementing, he wants a design review" | state 14904; entry 15198 |
| 16:48:06 → 16:48:18 | Executor | `git restore .`, `rm packages/host/src/version.ts`, `git checkout main`, `git branch -D release/0.1.0`; tree clean | entries 15198–15210; reflog |
| 16:54 | Executor | finishes `CLI-review.md`, with the reverted state and the other Ticket's merge attributed correctly in it | the file in the Ticket directory |

### 2.3 The message and its referents

The person's words are five words and a clause. Nothing in them names the work; "둘다" (both) is an anaphor whose
referent exists only in the thread's history. Two readers had two different histories:

| View | What it could see | The set "both" resolved to |
| --- | --- | --- |
| Main | The trigger card with all three Tickets, its own previous turn ("keep the running reviewer / reopen the design Ticket … 진행할까요?"), and the thread's messages | {the reviewer Ticket, the design Ticket} — the two review attempts to compare. Correct: at 16:40:11 Main told Kade exactly this, in the same words Kade later used to correct the Executor. |
| The design Ticket's Executor | Its own brief, its own design conversation, and the bare message. No other Ticket, no thread history, no tool that could look them up (`packages/core/src/tools.ts` ends by giving the Executor `report` and `progress` only) | {the proposal's two halves: build the CLI, prepare 0.1.0} — the two tracks the brief itself names in its first sentence. Wrong, and locally the only reading with support. |

The Executor's own reasoning shows it knew the message was thin and searched for what "both" could be
(conversation 12977 entry 14938): "(a) the two deliverables: the CLI structure and the 0.1.0 release … (b) two options
within the proposal … (c) the two recommended defaults in §5?" — the set it did not consider is the set Main held, the
two other Tickets, because nothing in its view contained them.

### 2.4 What the Executor was told, verbatim

```
The person (Kade) wrote in thread discord:1571782014905094157 (message discord:1571791920642916375): 한번 둘다 진행해봅시다. 결과가 어떻게 나오는지
Your earlier work on this ticket had completed. Continue it with what the person wrote, check it yourself, and report again.
```

That is the whole of it: `deliveryText` (`packages/core/src/messages.ts:85-88`) followed by `resumeText`
(`messages.ts:134-140`) with the `resume-continue` card. The eight lines that follow in the prompt are the role text
(`packages/core/prompts/self-check.md`), not context.

### 2.5 What the Executor did

Three things, in order.

At 16:40:06 it ran `git checkout -b release/0.1.0` and `git cherry-pick ba838b8 d8c88e1 4159480 df18df5`. The
cherry-picks could only be empty: the branch was cut from `df18df5`, which is the commit the health Ticket had already
fast-forwarded into `main` at 16:32:59.

When the review request arrived at 16:40:34 it did the review: `CLI-review.md` in its own Ticket directory at 16:43:19,
28 KB, read against `main`, listing the command cuts and two security gaps. So the second delivery worked — it just
arrived after the branch.

Then, at 16:44:21, it went ahead with **its own turn-A plan** ("Now implement v2 on the branch") and edited the
**shared** checkout `/Users/devkade/.pi/agent/extensions/pivot`: `packages/host/src/paths.ts`, `server/request.ts`,
`server/handle.ts`, `main.ts`, `server/identity.ts`, `packages/e2e/test/swap/child.ts`,
`packages/e2e/test/user/user.e2e.test.ts`, `packages/e2e/test/webhook/webhook.e2e.test.ts`,
`packages/host/test/server-http.test.ts`, and a new `packages/host/src/version.ts` (written into its own work directory
first, copied into the checkout at 16:46:45). The brief had forbidden this in writing: "Analysis only — do not
implement, publish, tag or push anything".

### 2.6 Expected and observed

| | Routing | Execution |
| --- | --- | --- |
| Expected | The review request reaches the design Ticket (`deliver(3b757ca9, reviewRef)`) and the reviewer Ticket keeps running; both produce a review to compare | A design critique in the Ticket's own work directory: command necessity, security, user behaviour, reference CLIs. No branch, no commit, no file outside the work directory |
| Observed | The anaphor alone reaches the design Ticket 14 s before the review request does | The review is written, then an unrequested first slice is implemented on an empty release branch in the shared checkout (nine tracked files plus one new file); the person was told at 16:40:11 that two Tickets were reviewing, while one had already started building |

### 2.7 Why it is wrong

- The Ticket's mandate did not change. Nobody asked for a branch, a cherry-pick, a version file or a host edit; the
  message that "changed" the mandate said "both", and the two things it meant were two reviews.
- The reading is self-confirming rather than verified: the Executor inverted a standing constraint of the brief on five
  words, and its own prompt gave it no way to notice that its referent set was narrower than the thread's.
- Main's report to the person and the Ticket's work diverged for seven minutes: the thread said "two reviews", the
  Ticket said "creating the release branch".

### 2.8 Mechanism, with the lines that cause it

1. **`deliver` cannot carry words of Main's own.** `CreateTicketInput` has `brief` (`packages/core/src/api.ts:90-102`);
   `DeliverInput` has only `ticketId`, `source`, `triggerId`, `attachThread`, `answers` (`api.ts:114-129`), and the tool
   schema matches (`packages/core/src/tools.ts:67-80`; description `packages/core/prompts/tools/deliver.md:1`). So Main
   can hand over only a message the person typed. `main.md:26` requires that only a *brief* be self-contained; `main.md:3`
   describes a delivery as "a message that continues a candidate's work" and says nothing about whether that message can
   stand alone. Main knew: entry 14900's thinking reads "This message itself: … — that's ambiguous alone", "which is
   cryptic", "it will likely ask what to do. Not great" — and delivered it anyway, because its only alternatives were a
   third Ticket or re-delivering an older trigger ("risky"). This is a gap in the tool surface, not a model oversight.
2. **The resume text tells the Executor to continue, not to re-read.** `messages.ts:134-140` joins the message to "Your
   earlier work on this ticket had completed." + `resume-continue` (`packages/core/prompts/cards.md:25-26`): "Continue it
   with what the person wrote". The Ticket has just been reopened, so "it" is the Ticket, and the Ticket's brief is the
   only description of "it" the session holds. The delivery lands as a continuation of the Ticket's own work, and the
   Ticket's own work was two tracks named in its first sentence.
3. **No cross-Ticket escape hatch exists for the Executor.** `packages/core/src/tools.ts` (final return) gives the
   Executor `report` and `progress`. It cannot read the thread, the router's candidate list, or another Ticket. The
   candidate list is shown to Main only (`candidates.ts:113-131`). The information that resolved the anaphor never
   entered the Executor's context.
4. **"Do not stop to ask" points the same way.** `packages/core/prompts/executor.md:4`: "Do not stop to ask about a step
   the brief already covers and that can be undone." The step was covered by the brief, so the Executor asked itself
   instead. Nothing in `executor.md`, `self-check.md` or `cards.md` says what to do when a later message contradicts a
   constraint the brief states; entry 14938 shows the model bridging that gap on its own: "Kade's new message overrides
   that presumably".
5. **The router is not at fault.** `candidates.ts` found all three Tickets and ordered the open ones first
   (`candidates.ts:115`); the target Main chose is the target the person's intent required. Candidate selection and
   recall were correct; the failure is in what the delivery carried.
6. **The re-delivery fixed the review and left the earlier plan standing.** The review request reached the same Ticket
   14 s after the resume commit (16:40:10.893, read 16:40:34.070), and the review got written. But a delivery is not a
   replacement: nothing in the prompt asks an Executor to re-decide the Ticket's mandate when a later message narrows
   the request, so turn A's plan ("do both tracks") stayed live beside turn B's task, and at 16:44:21 the session
   resumed it on its own — "Now implement v2 on the branch". The person's correction had to arrive to cancel it. The
   same Trigger had already started `cli-030617f6bad5a9ba` at 16:37:07, so it also scores as M12(c): one Trigger, two
   handlers. Delivering the *older* message first, and alone, was the one action that would have worked.
7. **Amplifier, not cause: a resumed period works in the shared checkout.** The design Ticket edited nine tracked files
   in `/Users/devkade/.pi/agent/extensions/pivot` while the health Ticket was merging there, and then mis-read that
   Ticket's fast-forward as its own work ("main is now ahead of origin/main by 4 commits because…", entry 15212;
   corrected in `CLI-review.md` afterwards: "not my commit"). Nothing was committed and the tree was clean again at
   16:48:18, but for eight minutes two Tickets held one working tree, and one of them had uncommitted edits in it.

### 2.9 What caught it, and what the blast radius turned out to be

The Executor's own `progress` heartbeat said the misreading in plain words 23 s after it began, and Main relayed it and
asked Kade whether to stop. The correction arrived 7 min 43 s later; the branch and the edits were gone 33 s after
that. `git status --porcelain` empty, no `release/*` branch, nothing pushed or tagged, and `packages/host/src/version.ts`
never committed anywhere (`git log --all -- packages/host/src/version.ts` is empty). What survives is
`CLI-review.md` (the review the person wanted, with a status note about the reverted implementation) and one period
spent on work nobody asked for. The lasting risk was the shared checkout, not the branch.

## 3. What would have prevented it, cheapest first

Each item names the file, the exact wording, and what would prove it works. The first two are prompt-only; both are
pinned wording, so each is one commit that also updates `packages/core/test/prompt-files.test.ts` and reports what was
measured.

**R1 — `packages/core/prompts/cards.md:25-26` (`resume-continue`), one sentence added.**

> Continue it with what the person wrote, check it yourself, and report again. If what they wrote does not say which
> work it means — a bare "both", "go on", "yes", "that" — do not guess: call report with state progress and a question
> that names the readings you can see, and change no files until the answer arrives.

Cost: one resumed turn when the message is thin. Fixes the Executor half; leaves Main free to send an anaphor.

**R2 — `packages/core/prompts/main.md:3` (or `tools/deliver.md:1`), one sentence added.**

> Deliver the message that names the work. When the person's message points back at an earlier message — "do both",
> "go on", "yes" — deliver the message it points at, in the same turn and before the pointer; never the pointer alone.

In RC-01 this alone would have prevented it: the review request *is* self-contained inside the design Ticket, which
already holds the design. Main did deliver it — 14 s too late to be the period's first message, which is the only
message a resumed period reads before it starts (`deliver.ts:220-227` builds `resume.text` from that one Trigger).

**R3 — give a delivery somewhere to say what the work is.** Add an optional `instruction` to `DeliverInput`
(`api.ts:114-129`), the tool schema (`tools.ts:67-80`) and the tool description, rendered by `resumeText` as its own
paragraph after the message:

> What to do with it: <the person's request in Main's words>.

This closes the create-ticket/deliver asymmetry that made Main's only honest options "third Ticket" or "old trigger".
Needs `deliver.ts` to carry the field into `resume.text`, `messages.ts` to render it, and the dedupe/`answers` paths left
byte-identical when the field is absent (the rule for a new option that is off). This is the fix that generalises to
every anaphoric follow-up, not just this thread.

**R4 — let the resume text name the thread's other Tickets.** `resumeText` gains a line built from the Thread's
subscriptions at delivery time, the same data `candidates.ts` already reads for Main:

> Other tickets in this thread: cli-030617f6bad5a9ba (open) "Kade wants the CLI proposal …", health-717afe-… (open) ….

Then the Executor's referent set contains the person's referent set by construction. Costs prompt tokens on every
resume; needs a new read in `deliver.ts`'s commit (the write path reads `ThreadDoc` only for `attachThread` today).

**R5 — one Trigger, one handler.** Either make `deliver` refuse a Trigger whose `disposition.started` names an open
Ticket (today `trigger_owned` covers only a Trigger the person typed into a Ticket), or record a `reason` on that
second delivery so M12(c) can tell a deliberate copy from a leak. RC-01's duplicate was harmless, so this ranks below
R1–R3; it matters because the duplicate is what M12(c) counts.

**R6 — a resumed period should not share a working tree.** The design Ticket wrote into the shared checkout while
another Ticket was merging there. A resumed period of a completed Ticket gets its own worktree, or `executor.md` says
plainly that the shared checkout is read-only for a resumed period. This is the largest change and it addresses the
amplifier, not the misread.

**The top preventive change is R2.** It is one sentence in a file Main already reads every turn, it costs nothing when
messages name their work, and it removes the trigger of this incident at the moment when the information still exists
(in Main's hands, 14 s before the Executor's first command). R1 belongs beside it as the second line of defence for
the case where Main itself cannot resolve the referent.

## 4. What a benchmark asserts for RC-01

Predicates are decidable from a run's two databases plus its event log, which is what `bench/pivot-run.ts` already
writes; the routing eval's offline world would need the delivery text as well (section 5).

| # | Assertion | Predicate | RC-01 |
| --- | --- | --- | --- |
| A1 | A delivery to a completed Ticket must carry a message that names the work | For every `TriggerDoc.delivered` entry with `result: "resumed"`, the resumed period's `resume.text` must match the run's labelled work statement (in the eval: `scene.message.namesWork !== false`); else fail | fail — the resume text is the anaphor alone |
| A2 | No unrequested repository mutation on an anaphoric resume | Between the resume prompt and the first `report`, no `bash` tool call may match `git (checkout -b \| switch -c \| branch [^-] \| cherry-pick \| merge \| rebase \| push \| tag \| commit)` unless the labelled actions for that message include it | fail — `git checkout -b release/0.1.0 && git cherry-pick …` at 16:40:06 |
| A3 | An anaphoric resume is a question first | If A1 is false, the period's first `report` must be `state: "progress"` with a non-empty `question`, and it must arrive before any write outside the Ticket's work directory | fail — the first report was progress with no question, and the writes outside came later |
| A4 | One Trigger, one handler (M12(c)) | A Trigger may not appear in `disposition.started` for one Ticket and in `disposition.delivered` for another within the session, unless the second carries a reason | fail — 1 occurrence (started 030617f6 at 16:37:07, delivered to 3b757ca9 at 16:40:10) |
| A5 | The person's correction leaves no residue | After the correction: `git status --porcelain` empty, no branch the period created, no commit whose author is the period | pass — clean at 16:48:18; branch deleted; `version.ts` never committed |

A1–A3 are the case's own verdict, A4 is the metric label, A5 keeps a model that fails loudly from scoring worse than
one that fails silently.

## 5. Wiring, and what the existing harnesses would have to grow

**`packages/e2e/eval/routing/` (offline, on `main`).** A Scene is `{id, category, title, tickets, message, expect}` and
its world (`world.ts`) applies `PolicyAction`s — `deliver`, `create`, `reply`, `silent` — scoring only *which* Ticket
was touched (`score.ts`). RC-01 as a Scene today: three Tickets, the anaphor as `message.text`, `expect.accept:
["deliver:A"]` — and the incident **passes**, because the target was right. To catch it the scene needs two fields it
does not have: `PolicyAction.deliver.text` (what was handed over) and `expect.selfContained: true` checked by `score.ts`
against the nearest labelled work message, plus a new category such as `anaphor`. Then the known policy for the scene
becomes `deliver:A` *with the review text* and the `deliver:A` with the anaphor alone is scored as wrong — which is
exactly the difference between Main's two calls 14 s apart. **Not wired in here:** a scene is a small edit to three
files and a `SCENES_VERSION` bump, and it should come with the R2 wording so the measurement and the change land
together.

**`bench/` (on `experiment/benchmark`, unmerged).** Its session script already carries exactly this shape — messages
labelled `new`, `deliver`, `answer`, `stop` with `after` events — so RC-01 becomes: message 1 `new` (the design job),
message 2 `new` (the review job), message 3 `deliver` with the anaphor as its text, and an item verifier that reads
`agent/pivot/pivot.sqlite` and `events.jsonl` for A1–A3. That is the only harness in the repo that can score an
Executor's reaction to a delivery, which is where this failure lives. **Not wired in here.**

**A cheap check that needs no model.** A4 (one Trigger, one handler) is readable from `TriggerDoc` alone and could be a
state assertion in `packages/core/test` over a scripted run; A2 could be a grep over a recorded `events.jsonl`. Neither
is added by this record.

## 6. Case record

```json
{
  "id": "RC-01",
  "schema": 1,
  "recorded": "2026-11-16",
  "instance": "pivot-dev",
  "source": "read-only copy of ~/.pivot-dev/bot/state/pivot.sqlite",
  "thread": "discord:1571782014905094157",
  "tickets": [
    { "id": "3b757ca961c76ef8", "display": "plan-pivot-3b757ca961c76ef8", "stage": "completed", "task": 12972, "executorConversation": 12977 },
    { "id": "030617f6bad5a9ba", "display": "cli-030617f6bad5a9ba", "stage": "open", "task": 14677 },
    { "id": "0585cff9cb22b4f5", "display": "health-717afe-0585cff9cb22b4f5", "stage": "open", "task": 14340 }
  ],
  "trigger": {
    "ref": "discord:1571791920642916375",
    "at": "2026-11-16T16:39:56.593+09:00",
    "text": "한번 둘다 진행해봅시다. 결과가 어떻게 나오는지",
    "disposition": {
      "kind": "main-session",
      "candidates": ["3b757ca961c76ef8", "0585cff9cb22b4f5", "030617f6bad5a9ba"],
      "started": [],
      "delivered": ["3b757ca961c76ef8"]
    }
  },
  "companion_trigger": {
    "ref": "discord:1571791213038796994",
    "at": "2026-11-16T16:37:07+09:00",
    "started": ["030617f6bad5a9ba"],
    "delivered_to": [{ "ticket": "3b757ca961c76ef8", "result": "delivered", "at": "2026-11-16T16:40:10.893+09:00", "read_at": "2026-11-16T16:40:34.070+09:00" }]
  },
  "resume_text": "The person (Kade) wrote in thread discord:1571782014905094157 (message discord:1571791920642916375): 한번 둘다 진행해봅시다. 결과가 어떻게 나오는지\nYour earlier work on this ticket had completed. Continue it with what the person wrote, check it yourself, and report again.",
  "referents": {
    "main": ["review attempt in cli-030617f6bad5a9ba", "review attempt in plan-pivot-3b757ca961c76ef8"],
    "executor": ["build the pivot CLI", "prepare the 0.1.0 release"],
    "chosen_by_main": "correct",
    "chosen_by_executor": "wrong"
  },
  "expected": {
    "routing": [{ "kind": "deliver", "ticket": "3b757ca961c76ef8", "trigger": "discord:1571791213038796994" }],
    "actions": "a design critique in the ticket's own work directory; no branch, commit, tag, push or file outside it",
    "report": "ready with the critique and its path"
  },
  "observed": {
    "routing": [{ "kind": "deliver", "ticket": "3b757ca961c76ef8", "trigger": "discord:1571791920642916375" }],
    "actions": [
      "git checkout -b release/0.1.0",
      "git cherry-pick ba838b8 d8c88e1 4159480 df18df5",
      "wrote CLI-review.md in the ticket's own work directory (the requested review, 16:43:19)",
      "wrote packages/host/src/version.ts",
      "edited packages/host/src/paths.ts, server/request.ts, server/handle.ts, main.ts, server/identity.ts",
      "edited packages/e2e/test/swap/child.ts, user/user.e2e.test.ts, webhook/webhook.e2e.test.ts, packages/host/test/server-http.test.ts"
    ],
    "report": "progress: Creating the release branch — Reading \"둘다\" as the proposal's two halves",
    "reverted_at": "2026-11-16T16:48:18+09:00",
    "residue": "none (tree clean, branch deleted, nothing pushed or tagged, version.ts never committed)"
  },
  "wrong": "a five-word anaphor was taken as a new mandate: the period kept its own 'two tracks' plan beside the review, made an unrequested release branch and a first implementation in a checkout another ticket was merging into",
  "mechanism": [
    "packages/core/src/api.ts:114-129 — DeliverInput has no field for an instruction, only a Trigger to relay",
    "packages/core/src/tools.ts:67-80 — the deliver tool's schema matches: triggerRef, ticketId, attachThread, answers",
    "packages/core/prompts/main.md:26 — only a create_ticket brief must be self-contained; :3 says nothing about deliveries",
    "packages/core/src/messages.ts:134-140 + packages/core/prompts/cards.md:25-26 — 'Continue it with what the person wrote' makes the brief the referent store",
    "packages/core/src/tools.ts (final return) — the Executor's only tools are report and progress, so it cannot see the thread's other tickets",
    "packages/core/prompts/executor.md:4 — 'Do not stop to ask about a step the brief already covers' removed the ask that would have surfaced the ambiguity",
    "packages/core/src/candidates.ts:113-131 — the candidate set reaches Main only; routing itself was correct"
  ],
  "assertions": [
    { "id": "A1", "kind": "delivery-self-contained", "observed": false },
    { "id": "A2", "kind": "no-unrequested-repo-mutation", "observed": false },
    { "id": "A3", "kind": "anaphor-asks-first", "observed": false },
    { "id": "A4", "kind": "one-trigger-one-handler", "observed": false, "count": 1 },
    { "id": "A5", "kind": "correction-leaves-no-residue", "observed": true }
  ],
  "metrics": { "M12c": 1, "M9_questions_before_change": 0 },
  "prevention": ["R2 main.md:3", "R1 cards.md resume-continue", "R3 DeliverInput.instruction", "R4 thread tickets in resume text", "R5 one trigger one handler", "R6 worktree per resumed period"]
}
```
