# `@pivot/coding-tools`: one package, four entries, out of the core

Status: ready-for-agent
Type: task

## What

The four coding tools are always wanted together (the owner, 2026-11-12, after reading Ultimate's `coding-tools`), so the
package is one and the entries are four: `tool-bash`, `tool-read`, `tool-write`, `tool-edit`, each with
`settings.tool` naming the one tool it contributes (`enabled: false` still switches one off).

Moves: `packages/core/src/tools.ts`'s constructors (read/write/edit), the `bash` constructor and `shell-env.ts` from
`extensions/tool-bash`, `confinedToWorkDir` (07) and the image processor (`BuiltinExecutorOptions.images`, created lazily
on the first image), the codemode extension as a fifth entry `tool-codemode` with its default decided here.

Contract: `check:deps` B15 becomes "an entry whose package is `@pivot/coding-tools` contributes the tool its `tool`
setting names"; the scaffold's `tool` template emits this shape. Core loses `builtinFileTools`, the shell environment and
the three tool imports; `BuiltinExecutorOptions` keeps only what the entry cannot own (workRoot, agentHome).

## Done when

A deployment with no coding-tools entry has today's tools, order, prompt and pins byte for byte; `enabled: false` on
`tool-read` leaves `bash`, `write` and `edit`; the four tools' own tests (large image, confinement, shell env) live in the
package; the agent contract passes per entry; `npm run check:deps` has the new B15 with a violating fixture.
