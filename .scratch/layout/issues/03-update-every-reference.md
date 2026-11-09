# Update every reference to the old paths

Status: resolved
Type: task
Blocked by: 02

Also every mention of `SOUL.md`, `MAIN.md` and `EXECUTOR.md` (ADR 0013, `instructions.ts`, `instructions-cli.ts`, the host tests, `docs/environments.md`), the `soul` and `role` layers in code, and the size-cap messages that name those files.

## What

Update the places that name the old layout. Found by search (about 52 lines outside `.re0/`, read, not run):

- ADRs 0008, 0009, 0010, 0012 and 0013 (path text; add a superseding ADR from issue 01, do not rewrite history), `docs/environments.md`, `docs/architecture/overview.md`, `docs/roadmap.md`, `GLOSSARY.md`;
- `scripts/deploy.sh`, `scripts/check-deps.test.ts`;
- the `verify-pivot` and `verify-environments` skills: `SKILL.md`, `scripts/env.sh`, `launch.sh`, `deploy-sandbox.sh`, `check-isolation.sh`, `features/pivot-home.md`;
- host tests that build paths by hand (`status`, `instructions`, `check-config`, `paths`, `config`, `setup`).

Do not edit `.re0/` records; they describe what was true when written.

## Acceptance

- A search for `/bot/` and `.pivot/bot` outside `.re0/` and the superseding ADR finds nothing that describes the current layout.
- `npm run check`, `npm test`, `bash` of the deploy and environment checks pass.

## Answer

Done with layout/02: `docs/adr/0014-…`, ADR 0012's listing of `bot/`, ADR 0013's layer table and its closing paragraph, `docs/environments.md` (instructions, LaunchAgent log paths, backups), `docs/architecture/overview.md` (operator socket, directories), `GLOSSARY.md`, `AGENTS.md`, the plist template, `scripts/deploy.sh`, both verification skills' scripts and feature notes, and `verify-pivot`'s instruction fixtures (now `bot/AGENTS.md` + `agent/AGENTS.md`). The draft in `.scratch/layout/adr-draft.md` moved to `docs/adr/` and the draft file is now a pointer.
