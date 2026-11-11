# Tools, prompt sections and subagents attach as entries

Status: ready-for-agent
Type: task
Blocked by: 02

An `agent` capability carries tools, prompt sections and subagent declarations into Main's bundle or an Executor's
conversation (subagents only in the latter). The period tools stay in reserved core bundles, so a Pivot with no `agent`
entry behaves exactly as today.

## Done when

A test pins the off state byte for byte (no entry: same prompt, same tools); a hash pin is updated in the same commit if
any model-facing text moved.
