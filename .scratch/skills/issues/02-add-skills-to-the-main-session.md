# Add skills to the Main Session

Status: resolved
Type: grilling
Blocked by: 01

## Question

Main has no file tools, so how does a Main skill's body reach the model, and what stops that path from becoming a way to read files?

## What a Main skill is for

Procedures for Main's own job, written by the operator in `<PIVOT_HOME>/bot/.agents/skills/`. Examples that fit Main's role (none of these exist yet):

- how to write a self-contained brief for `create_ticket` for a kind of work, such as research, code change or a recurring check;
- how a status answer reads for a team, and which open questions to mention;
- how to word a question to a person in a given messenger or channel;
- house rules of a team's channels (who may ask for what, what is out of scope);
- how to answer when a Capability is missing.

A skill that teaches work procedures belongs to the Executor set, not here.

## Options for delivery

1. **A `skill` tool.** Main gets one read-only core tool: `skill {name}` returns that skill's body. It only resolves names from the loaded Main list, so there is no path argument and no filesystem access. The prompt lists name and description (what `formatSkillsForPrompt` produces, adjusted for a tool call instead of a file read). Adds one tool to Main's declarations: the tool list changes for every Main conversation, including prompt cache for existing ones.
2. **Inject the bodies.** Append each Main skill's body as an instruction layer (ADR 0013), like `MAIN.md`. No new tool and no loading step. Costs prompt size every request, so only short skills fit; there is no "list, read when needed".
3. **A restricted `read`.** Give Main pi's `read` limited to the skills directory. Smallest change in wording, but it is a file tool on Main; ADR 0001 says Main has none, so this needs a stated exception and a test.
4. **A person invokes it.** As in Ultimate's `/skill:name`, the operator names a skill in a message and the host injects the body into that Trigger. No tool and no list in the prompt; Main never chooses a skill itself. Weakest use of skills but needs no change to Main's declarations.

My read (a guess, not tested): option 1 is the closest to how pi uses skills while keeping ADR 0001 intact, and option 4 is the cheapest first step. Decide by the acceptance checks below.

## Constraints to carry into the decision

- With no Main skills, nothing about Main's prompt or tool list changes. If option 1 adds a tool, it must be added only when at least one Main skill exists, and a test pins the unchanged case.
- A skill ranks below the core layer. Test one skill that says the opposite of a `main.md` rule (for example "stop the ticket when the watchdog fires") and show the rule of `main.md` still holds, either by the model's behaviour on the fake model's scripted turn or by where the text sits in the prompt.
- A skill is the operator's own text, not scanned for injection, as with `SOUL.md` (ADR 0013). A project's `AGENTS.md` is different (someone else's text); Main skills never come from a project.
- Exactly-once and idempotency are untouched: a `skill` tool returns text and writes nothing, so it is safe to replay (`replay: "safe"`, with the reason comment Pivot's other read tools carry, if any).
- Recovery: Main is a long-lived Durable conversation. A restart reloads the list; a skill removed while a turn is in flight must fail with a plain "unknown skill" result, not crash the turn.

## Acceptance for closing

1. A decision among the four options, with the reason.
2. If code follows: a test that a Main with no skills sends the same prompt and tool list as today; a test that a listed skill's body reaches the model and an unlisted name or a path does not; a test that no file outside the skills directory is readable by Main.
3. `npm run instructions` shows Main's skill list and its source, next to the Executor's.
4. An A/B on a fixed set of Triggers with one example skill (for example the brief-writing skill): did Main's briefs change, and did routing (deliver vs create_ticket vs reply) change? A change in routing is a regression; the point of a Main skill is its wording, not its decisions.

## Answer

Option 1: a `skill` tool that resolves only names from Main's loaded list and returns the body; no path argument. Added only when at least one Main skill exists. Main's skills live in `bot/.agents/skills/`. Acceptance items 2-4 above become the tests of the implementing task. Record: `.scratch/layout/decisions.md` (Q5).
