# Tools, prompt sections and subagents attach as entries

Status: ready-for-agent
Type: task
Blocked by: 02, 13

An `agent` capability carries tools, prompt sections and subagent declarations into Main's bundle or an Executor's
conversation (subagents only in the latter). The period tools stay in reserved core bundles, so a Pivot with no `agent`
entry behaves exactly as today.

The proposed placement, to confirm against issue 13's answer:

| Entry | Takes | Scope |
|---|---|---|
| `main-compaction` | `compaction.ts` (176 lines) and its one hook wire in `runtime.ts:89` | main |
| `executor-skills` | `host/src/skills.ts` (133 lines) and the section renderer | executor |
| `executor-images` | the Photon initialisation in `host/src/main.ts:60-64` (lazy, because `create` is synchronous) | executor |
| `executor-codemode` | the codemode extension (16 lines), off by default | executor |
| `executor-subagents` | new; `subagents` declared on the profile | executor |

Two rules come with this ticket either way: a tool, task or prompt-section name contributed twice is refused at load
naming both entries, and an entry switched off (`enabled: false`, P11) leaves today's behaviour byte for byte.

## Done when

A test pins the off state byte for byte (no entry: same prompt, same tools); a second provider of one tool or section
name is refused at load; a hash pin is updated in the same commit if any model-facing text moved.
