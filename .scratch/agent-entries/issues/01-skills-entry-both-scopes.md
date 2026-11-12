# `scope: "both"` in the agent contract, and one `skills` entry

Status: ready-for-agent
Type: task

## What

`AgentAPI.scope` is `"main" | "executor"` and the contract asserts one bundle; `agentBundles` pushes the entry's Durable
name into one list (`packages/host/src/agent-entries.ts:70`). The owner wants one `skills` entry that applies to both.

1. `scope: "main" | "executor" | "both"`; `agentBundles` adds a `"both"` entry to both lists; the contract case becomes
   "joins one bundle, or both, and never neither".
2. `@pivot/agent-skills` (a new package): moves `packages/host/src/skills.ts` (133 lines: scan, frontmatter, render) and
   `main.ts:72`'s closure. Settings `{ include?: string[] }` (today's `executors.builtin.skills`). `create` returns
   `{ agent: { scope: "both", durable: defineExtension({ name: "pivot.skills", sections: [section(SKILLS_SECTION_KEY, render)] }) } }`.
   The section renders only when the conversation has a tool that can open a skill (`read` or `bash`), as Ultimate does.
3. Host: `HostServices` gains `skillsDir` (the host owns the layout; `main.ts` passes `SKILLS_DIR`); the default entry
   `skills` joins `DEFAULT_AGENT_ENTRIES`; `executors.builtin.skills` moves to that entry by `migrate --settings-only`.
4. Core loses `BuiltinExecutorOptions.skills`, its section and its key.

## Done when

A settings file with no `skills` entry keeps today's prompt byte for byte (a pin test); an `include` list reaches the
Executor's prompt through the entry; `enabled: false` on `skills` removes the section and nothing else; the contract case
for `"both"` passes for the fake and fails for a bundle that joins neither.
