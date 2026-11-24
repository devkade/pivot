# Main answers an Executor's technical question

Status: needs-triage
Type: research

**From:** [spec](../spec.md), scenario C. Untangle's manager answers builders' technical questions itself; only
judgement calls reach the person. The talk names the person's attention as the limit on how many builders can run.

**Today:** an Executor's question becomes Attention and Main relays it to the person (GLOSSARY: Attention). Main has
no work tools, but `read` and `bash` were decided for it on 2026-11-12 (`.scratch/agent-entries/spec.md`, decision 4),
so it can read a repo's rules and code.

**Idea:** Main sorts each Attention. A question the repo's rules, code or earlier answers settle, Main answers and posts
one line to the Thread ("Main answered: ..."), so the person can still overrule it. A policy, product, irreversible or
cost question goes to the person as today.

**Architecture:** the answer path exists but is tied to a person. `deliver` takes `answers` (question ids,
`packages/core/src/deliver.ts`) and requires a `triggerId` and `source`: an answer is always a person's Trigger, recorded
in its Disposition. Main has no way to answer on its own, so this needs a core change: an answer whose author is Main,
recorded as such (so `npm run status` and the Thread show who answered), plus the Main prompt rule (`main.md` says
"never do the work yourself"). Without that record, an overruled answer could not be traced.

**Questions:**
- This changes Main's role (today it relays, never decides work). It needs the owner's decision and a line in
  GLOSSARY or the Main prompt; the prompt is pinned by hash and only appended to.
- Where is the line between technical and judgement? A wrong answer from Main costs an Assignment; asking costs the
  person's attention. A model evaluation scene (`packages/e2e/eval/questions`) could measure it.
- Does the person's overrule reach the Executor as an ordinary delivery?
