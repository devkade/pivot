# codemode: off in Main, on in the Executor with a zero section budget

> Records the codemode experiments (`.scratch/codemode`) and the operator's call on 2026-11-10: the Executor keeps it on by default with a zero section budget, Main stays off. Read the numbers before changing either.

The Built-in Executor and the Main Session can each be given `codemode` (a QuickJS sandbox where the model writes a script that calls the session's tools). Both were measured; the evidence argues for neither, and the operator chose to keep it on in the Executor with the smallest possible section (a 112-character lead line) and off in Main.

## What was measured

The Executor, two sets of program-checked Tickets ([report](../../.re0/iteration/codemode-ab/report.md)): four Tickets of two or three tool calls, and two Tickets that need many operations (12 files to double, 30 files to search). Completion did not move (4/4, 2/2 in both arms). Turns moved 13 → 12 on the short set and **8 → 8** on the long one. Every request gained about 1 116 tokens (`--explain`: a 1 636-character tool declaration plus a 2 829-character section that re-declares every tool as TypeScript for scripts), which is +42% and +56% of the prompt.

The Main Session, six finished Tickets and one question whose answer is not in Main's conversation: 2 turns off, 3 on, prompt 13 771 → 28 482. In the off arm the model issued **six `read_ticket` calls in a single turn**.

## Where the prompt cost comes from

The switch adds two pieces to every request. One is the `codemode` tool's own description (1 636 characters: the sandbox
rules, the globals `text`/`image`/`store`/`load`, `searchTools`, and the `@options` line). The other is its `codemode`
prompt section (2 829 characters here), which re-declares the session's tools **as TypeScript for scripts**: the same
schemas the provider already receives as JSON, once for the model's own `codemode` call and once for `tools.read(...)`
inside a script.

That repetition is not pure waste, and it is not ours to remove: the section carries what a JSON tool declaration does not
— the JavaScript identifier a script must use (`toCodemodeIdentifier`: `my-tool` becomes `my_tool`, with the raw name
printed beside it), the **return type** (`Promise<{ output, exitCode, … }>`, which decides whether a script reads `.data`
or the text), the namespace grouping `searchTools`/`describeTool` answer from, and the tools a sandbox can reach and the
API list cannot. In Pivot today the tool set is flat and every name is already a valid identifier, so the section *is* a
duplicate; with namespaced MCP tools it becomes the only place those tools are declared.

The library bounds it: `inlineBudget` defaults to 3 000 tokens of declarations, everything that does not fit is left to
`searchTools()`, and `deferred` and internal `pi.codemode.*` tools are never inlined. Measured against the built-in
Executor's six tools: budget 3 000 → 2 829 characters, 1 000 → 2 829 (they all fit), 400 → 1 131, **0 → 112**.

That lever is now wired, not just noted: `executors.builtin.codemode.inlineBudget` and its default of **0** for Pivot
(`compose.ts`, `BuiltinExecutorOptions.codemodeInlineBudget`). The section becomes the lead line plus "Some tools are not
listed: find them with `searchTools()`", and a script that needs a return shape calls `describeTool(name)` without a model
turn. With the switch on, one request costs 1 506 + 112 characters (about 405 tokens) instead of 4 335 (about 1 084).
Pivot's description of the switch stays off by default, so a deployment sees no change at all.

## The reference implementation costs less than our port of it

pi-coding-agent 1.5.0 ships codemode with the same QuickJS sandbox, and its settings decide what the model sees
(`docs/codemode.md`, `docs/settings.md`, `dist/extensions/codemode/tool.d.ts`):

- `codemode.mode: "on"` (default) keeps declared tools declared and lists in the `codemode` section **only tools that are
  not declared**; `"only"` hides the tools from the model and lists every tool scripts can call.
- Tool **exposure** is a policy per tool (`direct`, `model-only`, `codemode`, `deferred`, `hidden`), and MCP servers
  default to `codemode`: callable from scripts, never declared, found with `searchTools()`. MCP tool sets therefore never
  appear twice, and the `codemode` description does not change when a server connects.
- `codemode.inlineBudget` (3 000 estimated tokens) caps the section; `models` exposes classifiers and image models to
  scripts; `store()` writes are session entries, branch-aware.

`@earendil-works/pi-durable/codemode` is a port that keeps the sandbox, the journal and the section format but not those
policies: it lists **every** callable tool in the section, so with declared tools it duplicates them. Measured against the
Built-in Executor's six tools:

| Configuration | Added to every request |
|---|---|
| Pivot today: codemode on, section lists all six declared tools | +4 335 chars (≈1 084 tokens) |
| pi-coding-agent's default (`mode: "on"`, flat set: nothing undeclared to list) | +1 506 chars (≈377 tokens) |
| `mode: "only"` on a flat set (six tools hidden, listed once in the section) | +1 615 chars (≈404 tokens) |
| `mode: "only"` on a large MCP set | a saving: one capped section instead of dozens of declarations |

So the ~1 100-token cost is **our configuration of codemode**, not codemode's nature — but for six flat tools every
configuration still costs more than none, and the `only` mode only starts saving once the tool set is large enough to
replace. That is the second half of why the switch stays off: codemode is a prompt-compression mechanism for large or
remote tool sets, and a batching mechanism for dependency chains, and Pivot has neither.

## Why the savings do not appear

Three batching primitives already exist, and codemode duplicates the weakest:

1. **The model batches independent calls itself.** Six `read_ticket` calls are one assistant turn with six tool calls, not six turns; so are twelve `edit` calls and twelve image reads (the tools set: 5 turns in both arms, output −33%, prompt +52%). A loop of independent calls — the shape codemode is documented for — costs one turn already.
2. **`bash` batches anything a shell can express.** A loop over twelve files is one command; the long set finished in four turns off, not twenty-five.
3. **The read tools are queries.** `list_tickets` and `find_tickets` return a page with their fields, so Main does not need a per-Ticket call to know the list.

What remains for a script is the case none of these cover: a **dependency chain** whose next call's arguments come from the last result, deeper than a turn or two, or results too large to put in the context where only a digest is needed. Neither experiment's Tickets had that shape, and neither has the tools that would make it common — plugin-contributed Durable tools (MCP, 2nd milestone) and images are the plausible sources.

## Consequences

- `executors.builtin.codemode.enabled` defaults to **true** with `inlineBudget: 0` (the operator's call, 2026-11-10); `main.codemode.enabled` defaults to **false**. The evidence is against the Executor default: re-measured with that configuration, codemode costs +18% (short and long sets) to +42% (tools set) of the prompt and saves no turns — the one saved turn in the first run was variance. A deployment that wants the cheaper path sets `executors.builtin.codemode.enabled: false`.
- When the switch is off, the rest of the code is unchanged (a test pins that).
- No Ticket or Trigger changes shape: the two invariants the experiments checked still hold (one Trigger, one Ticket, one Report and one answer across a `kill -9` inside a script; a stop ends the script). Those results are in `.scratch/codemode/issues/01`.
- Reopening this needs a new harness run with a tool that `bash` cannot batch, or with a dependency-chain fixture — not an opinion. `packages/e2e/eval/codemode/` takes both with a new Ticket.

## Considered Options

- **Ship codemode on for the Executor only**: the measurements say it costs prompt and saves nothing on the shapes Pivot has.
- **Ship it read-only in Main** (the acceptance's third option): still adds the same ~1–2k tokens per request, and parallel calls already cover independent reads.
- **Remove both switches**: they are experiment scaffolding behind off defaults; keeping them costs one settings key and lets the re-run be configuration rather than code.
