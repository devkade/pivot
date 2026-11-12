# Decide the unit of an agent function

Status: resolved
Type: grilling

The owner approved the structure on 2026-11-12 and left one thing open: what counts as *one* feature when an agent
capability is packaged. This blocks ticket 08 only.

## The question

A package costs a `settingsSchema`, a `health()`, a contract test and a `package.json` line. What is the smallest thing
worth that? Three candidate rules, in increasing cost:

1. **One package per capability bundle.** A bundle is worth its own package when it brings at least two of: its own
   prompt section, its own tools, its own settings. (This is the placement proposed in ticket 08: `main-compaction`,
   `executor-skills`, `executor-images`, `executor-codemode`, `executor-subagents`.)
2. **One package per tool group.** The coding toolset (`bash`, `read`, `write`, `edit`) leaves the executor package and
   becomes its own agent entry. Uniform, but makes a package whose whole content is four constructor calls.
3. **One package per tool.** A file per tool. Most uniform, most ceremony; a 40-line tool carries a schema and a test
   suite.

## What the answer decides

- Where the `bash`/`read`/`write`/`edit` constructors live (executor package's `durable`, or an agent entry).
- Whether `services.agentDir` and `ticketWorkRoot` are enough for a tool that needs process-wide state (the image
  processor is the live example: `create` is synchronous, so it must either initialise lazily or the definition gains an
  `init?()`).
- How many hash-pinned prompt files exist, and whether their pins live in one file or one per package.
- Whether a name collision (two packages contributing `bash`, or two prompt sections with one id) is refused at load,
  which every option needs.

## Done when

One of the three rules (or a fourth) is written here with the reason, and ticket 08 carries it.

## Answer

**One tool, one package** (the owner, 2026-11-12), with three rules that keep it from becoming ceremony or from breaking
the core's boundaries:

1. **A tool that is not a period tool is its own package.** `@pivot/tool-bash`, `tool-read`, `tool-write`, `tool-edit`,
   `tool-codemode`, and every future tool. It carries its settings schema, its prompt section (if it has one), its
   contract test and its `health()`.
2. **Anything that is not a tool is its own entry too, one capability per package**: a hook (`main-compaction`), a prompt
   section (`executor-skills`), a subagent declaration (`executor-subagents`). A package never mixes a tool with an
   unrelated section.
3. **The period tools stay in the core's reserved bundles** (`B13`): `create_ticket`, `deliver`, `reply`, `stop_ticket`,
   `retry_ticket`, `read_ticket`, `find_tickets`, `read_health`, `report`, `progress` and the two tasks. They call core
   internals, and `B9` says only the core writes Pivot's documents, so they cannot be packages. This is the exception, and
   it is the one the boundary rules already force.

Two conventions come with it: the package name maps to the tool name (`@pivot/tool-<name>` provides `<name>`, checked by
`check:deps`), and a tool, task or prompt-section name contributed twice is refused at load naming both entries. An entry
switched off (`enabled: false`, P11) is how a single tool is disabled, which is what the owner wanted from the flag.

**Cost, accepted knowingly.** Around ten tool packages plus a handful of capability packages, each with a `package.json`,
a schema and a test. The mitigation is a kit, not a smaller rule: `@pivot/agent-kit` exports `defineTool(...)` so a tool
package is its constructor and its test, and a scaffold command writes the rest. The image processor moves into
`@pivot/tool-read`, which also settles the synchronous-`create` problem: that one package initialises lazily on its first
image and nobody else pays for it.
