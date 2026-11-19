# A Ready Report carries evidence a person can check

Status: needs-triage
Type: research

**From:** [spec](../spec.md), lesson 1. Untangle's one human gate is a person watching a recorded video of the feature
with test results before shipping; the talk stresses this is the step not to skip.

**Today:** an Executor Session checks its own work and reports Ready, and Pivot ends the Ticket as Completed with no
judgement (GLOSSARY: Ready, Completed). `report` already takes an `evidence` string, and `executor.md` asks for the
commands run and their results in it. The core puts it on the report card Main reads (`packages/core/src/report.ts`,
`evidence: ...` line); whether it reaches the Thread is up to Main's reply. It is text only.

**Idea:** keep "Pivot never judges completion" as is, and make the Ready Report carry what the Executor checked and
the artifacts behind it (test output, screenshots, a recording, a PR link), relayed into the Ticket's Thread so the
person can judge.

**Architecture:** structure P7 (`.scratch/structure/spec.md`) already proposes "evidence with a minimum form" as one
of four properties every Executor must hold, so this belongs in the Executor contract, not only the Built-in
Executor's prompt; the multiplexer Executor reads completion from a claim file that must carry evidence (P6). A gate
where a person decides ship has a planned home too: the Completion binding seam, where a Ticket is tied to an outside
object such as a pull request (a Followed Thread) whose merge ends it. That keeps Ready unjudged and puts the person's
decision on the merge, as Untangle does.

**Questions:**
- Should Main always relay `evidence` with a Ready, or a short form of it? That is Main prompt wording, pinned by hash
  (AGENTS.md: edit the prompt and its pin in one commit, with what was measured).
- Does `report` need a field for artifacts (paths, links) beside the free-text `evidence`?
- How does a file artifact reach a Thread? Today a Channel carries text only.
- Should the Ticket still end Completed on Ready, or wait for a person's acknowledgement? The latter changes the
  Ticket lifecycle and needs its own decision.

## Comments

### 2026-11-18: the owner likes show-me reports

From the console interview, after clicking through a prototype (`.scratch/console/prototype/brief-board.html`, fake
data, no Pivot behind it). Agreed: a Report reads the way the `show-me` skill (`~/.agents/skills/show-me`) answers a
question, a few lines of prose next to the smallest picture that makes the point, so a person understands one Ticket's
work from its Report alone and never opens the Executor Session.

What a show-me Report looks like:

- One or two lines first: what happened, in plain words.
- Then one picture per point, each with a short caption. The picture is the smallest that shows it:
  - what changed in files: a file-tree `diff`;
  - what changed in a flow: a call-tree `diff`;
  - why something fails, or who talks to whom: a `mermaid` sequence diagram;
  - what was verified: the command and its output as `code`;
  - a UI result: a screenshot.
- A change outside what was asked is marked inside the picture where it happened (`<- outside the brief`), not only in
  prose.
- It applies to every Report, not only Ready: a progress Report that found a cause shows the cause as a picture too.
- A question with options shows, per option, what choosing it produces (a `diff` of what goes into the release, say),
  so the person compares outcomes, not descriptions. This is the `preview` of ultimate's question cards, drawn the
  show-me way.

Where it shows: the console's Ticket card shows the first line and the first picture; opening the card shows the whole
Report. Main's one-line notice links to it.

This answers the first question above only in part. A show-me Report is Markdown with fenced blocks (```` ```diff ````,
```` ```mermaid ````), so it fits in the Report's `text` and the Executor prompt can ask for it. Screenshots and other
files still need a way into the Report and the Thread (the second question).

Still open, recommended in the interview and not yet decided by the owner:

- No Report schema for the body: `text` carries the show-me Markdown, by prompt convention (first fence is the card's
  picture, a last `Divergence: ...` line, `None` when the work matches the brief).
- One new field, `choices?: string[]` on a question, the recommended one first, so the console can answer with a button.
- Discord shows the same Markdown (it colours ```` ```diff ````); a `mermaid` block there becomes a link to the console.
