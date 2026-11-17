# `scope: "both"` in the agent contract, and one `skills` entry

Status: resolved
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

## Done

- `AgentAPI.scope` is `"main" | "executor" | "both"`; `agentBundles` keys its duplicate check per bundle (Main's `bash`
  and an Executor's `bash` are different bundles) and a `"both"` entry joins both lists. The contract case reads "joins
  one bundle, or both, and never neither", with a broken adapter that joins neither.
- `@pivot/agent-skills` (`extensions/agent-skills`): `packages/host/src/skills.ts` moved in whole; settings `{include?,
  paths?}`; one entry, `scope: "both"`, section key `skills`, rendered only where the conversation has `read` or `bash`
  (read from `PromptInput.agent.tools`, Ultimate's rule). Its own unit tests (moved from the host) and the agent contract.
- `HostServices.skillsDir`; the `skills` default entry; core lost `BuiltinExecutorOptions.skills` and its section;
  `main.ts`, `compose.ts` and `assemble.ts` lost the plumbing; `prompts-cli` reads the entry.
- `migrate --settings-only` moves `executors.builtin.skills` to `extensions.skills.settings`.

Verified: typecheck, check:deps, and the selection for this change (1003 tests, 0 fail). The Executor's prompt pin is
unchanged: the section renders the same function with the same settings.

Resolved by `5208e7a` (`feat(agent-entries): one skills entry for both roles, and scope both`): `"both"` is the third
`AgentAPI.scope` value (`packages/extension-api/src/agent-api.ts:20`), `agentBundles` adds a `"both"` entry to both
lists (`packages/host/src/agent-entries.ts:82`), and `extensions/agent-skills` is the one `skills` entry with
`scope: "both"` (`extensions/agent-skills/src/index.ts:30`). The contract case reads "joins one bundle, or both, and
never neither" and passes for the fake; the prompt pin and the `include`/off cases are in the Done block above.
