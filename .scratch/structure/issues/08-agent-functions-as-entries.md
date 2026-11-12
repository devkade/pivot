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
