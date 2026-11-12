# Decide the unit of an agent function

Status: ready-for-human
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
