# Tools, prompt sections and subagents attach as entries

Status: ready-for-agent
Type: task
Blocked by: 02

An `agent` capability carries tools, prompt sections and subagent declarations into Main's bundle or an Executor's
conversation (subagents only in the latter). The period tools stay in reserved core bundles, so a Pivot with no `agent`
entry behaves exactly as today.

The placement, per issue 13's answer (one tool, one package; a non-tool capability is its own entry; period tools stay
in the core):

| Entry | Takes | Scope |
|---|---|---|
| `tool-bash`, `tool-read`, `tool-write`, `tool-edit` | the four constructors out of `builtin-executor.ts:49-83`; the shell environment (22 lines) goes with `tool-bash`, the image processor with `tool-read` (initialised lazily there) | executor |
| `tool-codemode` | the codemode extension (16 lines), off by default | executor |
| `executor-skills` | `host/src/skills.ts` (133 lines) and the section renderer | executor |
| `main-compaction` | `compaction.ts` (176 lines) and its one hook wire in `runtime.ts:89` | main |
| `executor-subagents` | new; `subagents` declared on the profile | executor |
| `extensions/executor-builtin` (an executor, not an agent) | lifecycle, the prompt (`executor.md`), the self-check section | executor |

Two rules come with this ticket either way: a tool, task or prompt-section name contributed twice is refused at load
naming both entries, and a package name maps to its tool name (`@pivot/tool-<name>` provides `<name>`, checked by
`check:deps`). `@pivot/agent-kit` carries `defineTool(...)` so a tool package is its constructor and its test, and a
scaffold command writes the rest.

## Done when

A test pins the off state byte for byte (no entry: same prompt, same tools); a second provider of one tool or section
name is refused at load; a hash pin is updated in the same commit if any model-facing text moved.

## Done

A vertical slice of the table, end to end, with the two rules that come with the ticket either way. The rest of the
table is listed below with why it waits.

**Built.**

- `packages/extension-api/src/agent-api.ts`: `AgentAPI` (`scope`, `durable`, `subagents?`) and `SubagentSpec`, exported
  from `index.ts`. `chord.ts` gained `defineAgentFacet`, the facet for an entry that fills no PivotExtensions slot.
- `packages/agent-kit` (`@pivot/agent-kit`): `defineTool({ name, scope, settingsSchema?, create })`. It builds the
  package's Durable extension (`pivot.tool.<name>`) and refuses a constructor whose tool is named something else, so a
  tool package is its constructor and its test.
- `extensions/tool-bash` (`@pivot/tool-bash`): the `bash` constructor and the filtered shell environment, moved from
  `packages/core/src/builtin-env.ts`. Its settings are `extraEnv`, which was a dead field on `BuiltinExecutorOptions`.
- Host: `packages/host/src/agent-entries.ts` holds `DEFAULT_AGENT_ENTRIES` / `withDefaultAgentEntries` (the host's own
  entries, filled in when the settings file names no entry with that id) and `agentBundles` (the duplicate-name refusal
  and the two bundles). `compose.ts` registers each agent entry's Durable extension (one line, as the frame allows);
  `config.ts` merges the defaults before importing; `main.ts` reads the `agents` map and hands the bundles on.
- Core: the four coding tools lost `bash`; the built-in Executor's profile names agent extensions **before** its own
  bundle, so the Executor's tool order is unchanged. `PivotCoreOptions.mainExtensions` names Main's agent extensions,
  resolved in the registry at open and re-applied when the stored selection differs.
- `check:deps` rule **B15**: `@pivot/tool-<name>` defines the tool `<name>`; `@pivot/agent-kit` joined B3's allowlist.

**The off state, and how today's tools stay on.** A settings file that names no agent entry gets the host's default
entries, so the deployment keeps the same tools, the same order, the same prompt sections and the same prompt as before
this change. There is exactly one way to get a tool: its entry. `"tool-bash": {"enabled": false}` in the file overrides
the default and drops that one tool. Pinned by `packages/host/test/agent-entries.test.ts`, whose `BEFORE` constant was
measured on commit 28a45a8.

**Tests.** `packages/host/test/agent-entries.test.ts` (6: bundle by scope and settings order; a tool name contributed
twice; a prompt section contributed twice; defaults fill only what the file left unnamed; the off state byte for byte;
`enabled: false` drops one tool). `packages/core/test/main-agent-entry.test.ts` (a main-scoped entry added after the
root exists reaches Main on the next open; fails if the re-apply is removed). `extensions/tool-bash/test/tool-bash.test.ts`
(the shell allowlist, a faux session's `bash` call, and that the package is one tool named after it).
`scripts/check-deps.test.ts` B15 case. Updated: `builtin-resources.test.ts`, the host config/setup/check-config
expectations, and the e2e children that wire `bash` the way `main.ts` does (`packages/e2e/test/bash-tool.ts`).

**Checked.** `npm run typecheck`, `npm run check:fast` (941 tests), and the e2e suites this change reaches:
`s1a.e2e.test.ts`, `s3.e2e.test.ts`, `codemode.kill.test.ts`, `recovery.kill.test.ts`, `watchdog.kill.test.ts`. No
model-facing text moved, so no hash pin changed (the Executor prompt's sha256 is pinned in the off-state test).

**Remaining.**

- `tool-read` (with the image processor), `tool-write`, `tool-edit`: mechanical repeats of `tool-bash` once the host can
  hand `images` to an entry; `read` needs the lazily initialised processor the host builds today in `main.ts`.
- `tool-codemode`: the table says off by default, but codemode is on for the Executor today, so moving it as written
  would change the off state. It needs the owner's call on whether the default entry ships enabled.
- `executor-skills`: `skills.ts` renders from the host's own file loader; the entry needs a service for it.
- `main-compaction`: the hook reads core internals (`rt.api.read`, `failpoint`, `reportExtension`). Moving it needs a
  core reader handed to an agent entry, which is a boundary change (B9) larger than this ticket.
- `executor-subagents` and `extensions/executor-builtin`: both wait on the Executor contract (issue 07).
- `@pivot/agent-kit` has no general `defineAgentEntry` yet (a hook or a section with no tool) and no scaffold command.
