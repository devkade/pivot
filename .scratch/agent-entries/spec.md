# The coding tools and skills leave the core

Status: ready-for-agent

Two entries the owner decided on 2026-11-12 while asking how Ultimate does it. Both are 08's "remaining" list, now with
the shape settled.

## What Ultimate does, and what we take from it

- Its coding tools are **one** extension (`extensions/coding-tools/server.ts`, 353 lines) holding `read`, `write`,
  `edit` and `bash`, with the image processor built once when the module loads, and the shared behaviour (work-dir
  confinement, shell environment, git attribution) in one place. The owner's point: these four are always wanted
  together, so four packages is ceremony.
- Its skills are a **prompt section** rendered for every agent whose conversation has `read` or `bash`: the names and
  descriptions are listed, with "when a task matches, read it before you start". The person can also type
  `/skill:name`. Scope order: clone, project `.pi/skills`, user `~/.ultimate/skills`, then the trusted project's
  `.agents/skills` and `.ultimate/skills`, later overriding earlier.
- The owner wants both for Pivot: **one `@pivot/coding-tools` package with four entries**, and **one `skills` entry
  that applies to Main and the Executor alike**.

## Decided

1. `@pivot/coding-tools` is one package. Its four default entries (`tool-bash`, `tool-read`, `tool-write`, `tool-edit`)
   each select one tool through their own settings (`tool: "read"` say), so one tool can still be switched off with
   `enabled: false` and the package is maintained once. Structure 13's "one tool, one package" becomes "one tool, one
   entry", and `check:deps` B15 changes with it: an entry's `tool` setting must equal the tool name it contributes.
2. `AgentAPI.scope` gains `"both"`: one entry whose contribution is the same in Main and in an Executor. The alternative
   (two entries of one package) would give the person two things to switch off for one capability. The contract case that
   asserts "exactly one bundle" becomes "one bundle, or both".
3. `@pivot/agent-skills` registers as one entry, `skills`, with `scope: "both"`. Its section lists names and
   descriptions exactly where the conversation has a tool that can open one (`read` or `bash`), as Ultimate does; a
   conversation without either gets no section, so Main's prompt does not change until it is given a reading tool.

4. **Main gets skills in full, and `bash`** (the owner, 2026-11-12): "no restriction on skills in Main, and put bash
   there too, because without bash it cannot handle simple things itself". So Main's bundle takes main-scope entries of
   `@pivot/coding-tools`: `read` (which is what opens a skill body) and `bash`. The same package serves both roles
   through the entries' `tool` and `scope` settings, and a name contributed in one bundle may repeat in the other (the
   duplicate rule is per bundle, not global).

## Open

- What a Main tool's working directory is. An Executor's tools run in the Ticket's directory; Main has none, so
  `main-bash` and `main-read` need a cwd the host names (the bot home, or the agent home). Decided in issue 02.
- Whether Main also gets `write`/`edit`. Not asked for; bash can write, so leaving them out keeps the blast radius smaller.

## Issues

| # | Title | Blocked by |
|---|---|---|
| 01 | `scope: "both"` in the agent contract, and one `skills` entry | |
| 02 | `@pivot/coding-tools`: one package, four entries, out of the core | |
| 03 | Skills reach Main once it can open one | 01 |
