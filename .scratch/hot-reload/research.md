# Skill loading and hot reload in p2 and Ultimate

Status: research notes, 2026-11-17. Two read-only explorers; paths are relative to each repo.
- p2: Pi monorepo apps/p2, checkout at ~/.pivot-dev/agent/tickets/6a2116cc486856c5/pi-ref (22fc026).
- Ultimate: ~/src/lab/ultimate (github.com/HazAT/ultimate, 019bbf9d).

## p2

Agent completed in 165.9s (63 tool uses, 98.7k token).

**Explored at "very thorough"** (skill load path, watcher stack, both reload layers, dev supervisor). All paths under `/Users/devkade/.pivot-dev/agent/tickets/6a2116cc486856c5/pi-ref`.

## 1. Skill loading

**Discovery + precedence.** One loader builds the whole prompt: `apps/p2/plugins/prompt/context-files.ts:107` `loadPromptResources`. Order:

1. Global `AGENTS.md`: `const global = join(directory, "AGENTS.md")` (`context-files.ts:122`, `<data>/AGENTS.md`).
2. Every ancestor `AGENTS.md` from `/` down to cwd (`agentsCandidates`, `:92`; loop `:128`), with the global file skipped when it is also an ancestor, compared by `realpath` (`:123-129`).
3. Skills, in this order: environment/global root, then project, then plugins — `context-files.ts:131-133`:
```ts
const environmentSkills = await skillFiles(files, skillsRoot);
const projectSkills = await skillFiles(files, files.paths.join(cwd, ".pi", "skills"));
const pluginSkills = (await Promise.all(pluginSkillRoots.map((root) => skillFiles(files, root)))).flat();
const paths = [...new Set([...environmentSkills, ...projectSkills, ...pluginSkills])];
```
`skillsRoot` is `<data>/skills` locally, `~/.pi/p2/skills` on a remote env (`plugins/prompt/worker.ts:117-123`); plugin roots come from the worker registry `PluginSkills` (`src/runtime/plugin-skills.ts:10`, contributed as `{ dir: pluginFile("skills") }`, e.g. `plugins/agent-plugins/worker.ts:18`).

Skill layout: "a directory holding `SKILL.md` is one skill and is not searched further; otherwise `.md` files directly in the skills root are skills, and subdirectories are searched for `SKILL.md`. Hidden entries and `node_modules` are skipped" (`context-files.ts:68-77`). **Dedupe/precedence: first skill of a name wins** — `if (!skills.has(name)) skills.set(...)` (`:156`); a file with no parseable frontmatter or `description` is skipped (`:150-157`).

**When re-read.** Never per request: a watch reloads on change, plus a 2 s (local) / 30 s (remote) fallback poll when watching is impossible (`plugins/prompt/environment.ts:72-129`, `fallbackMs`, `LOAD_TIMEOUT_MS = 60_000`). Watched targets (`environment.ts:76-92`):
```ts
...agentsCandidates(paths, cwd).map((path) => ({ path })),
{ path: await source.skillsRoot(), recursive: true, exclude: SKILL_EXCLUDES },
{ path: paths.join(cwd, ".pi", "skills"), recursive: true, exclude: SKILL_EXCLUDES },
{ path: await promptsRoot() }, { path: paths.join(cwd, ".pi", "prompts") },
...(source.pluginSkills?.() ?? []).map((path) => ({ path, recursive: true, exclude: SKILL_EXCLUDES })),
```
Privacy rule worth noting: "The global `AGENTS.md` stays local and is watched locally" — its own second observer group (`environment.ts:93`), because a remote env's home is a different file.

**How it reaches the model.** The skills body is *not* inlined. The listing is a prompt section, rendered per generation (`plugins/prompt/worker.ts:374-378`): `section("skills", …)` (tag false) returning text assembled in `context-files.ts:196-208`:
```
Use the read tool to load a skill's file when the task matches its description.
<available_skills>
<skill><name>…</name><description>…</description><location>…</location></skill>
```
Body is read only on `/skill:name args` expansion, through the conversation's environment: `expandPrompt(text, current.templates, current.skillFiles, (skill) => files.readText(skill.path))` (`worker.ts:386-400`; block format `templates.ts:108-131`). Skills with `disable-model-invocation: true` are hidden from the listing but still invocable (`:161`, `:191`). Slash completion/listing for TUI+web comes from the `PromptResources` object (`worker.ts:396-425`), fed by a `fingerprint`-diffed follow.

**Caching/dedupe:** loads are skipped when content is unchanged (`changed(resource, fingerprint)` pattern, `context-files.ts:135` builds the fingerprint); a reload only publishes when the fingerprint moves (`worker.ts:399-404`); `Environment` re-reads a failed parse once before reporting (`environment.ts:116-124`); plugin skills dir changes trigger a *rewatch* rather than a new observer per change (`worker.ts:307-320`, chained `rewatch()`).

## 2. Hot reload

**Three independent layers.**

*(a) File-content watchers → in-process snapshot rebuild.* `Observer` (`src/runtime/observe.ts:12-60`): "Watching is established before each load starts, so a change made during a load is never missed: every change, `overflow` (lost events, reconnect) or explicit `reload()` bumps a generation" (`:12-18`). Invalid read retried after `RETRY_INVALID_MS = 200` (`:6`). Failures keep the last valid state: `"Could not load prompt resources; keeping last valid state"` (`environment.ts:119-123`); same for `models.json` (`plugins/models/resources.ts:172-180`), `mcp.json` (`plugins/mcp/config.ts:165-184`), `projects.json` (`plugins/projects/store.ts:15-30`).

The mechanism is `NodeFileWatcher` (`packages/durable/src/env/node-watch.ts:141`): native `fs.watch` only triggers a **50 ms debounced rescan** compared against a snapshot (`:46`, `:136-141`), plus a 500 ms post-install rescan on macOS because "`fs.watch` returns before libuv's FSEvents stream is live" (`:47-52`); falls back to 2 s polling (`#switchToPolling`, `:471`) on Windows or unreliable FS types (NFS/SMB/FUSE…, `:61-77`). New directories get watchers before being scanned again.

Settings/models: `Resources` watches `["settings.json","models.json","models-store.json","auth.json"]` (`resources.ts:76-81`), builds a **fresh immutable `MutableModels` generation**, validates it fully, then swaps atomically:
```ts
applyModelConfig(next, config); // Build/validate completely before publishing.
this.current = next;                                    // resources.ts:212-213
```
Reads through a Proxy that binds at lookup to one generation, so "A stream waiting on auth must not switch providers during a reload" (`:84-90`); `harnessSettings()` exposes getters so "Requests/tool invocations already in progress keep the decisions/code they took; later phases read new values" (`:110-130`); the worker re-resolves models each use (`src/runtime/worker.ts:706-712`).

*(b) Plugin code → explicit build + rollout, in place.* Chord's watcher only *marks*: "`fs.watch` on every directory of the plugin roots and the app's base code … marks what changed and never applies it" (`packages/chord/src/node/plugins/watcher.ts:1-10`), `#markPlugin` (`:348-364`), `applied()` clears a mark only for the generation the build started from (`:202-207`). Applying is `rebuild()` (`src/hosts/server.ts:456-490`): build facets + TUI bundle first, **stop before rolling out on any failure** ("A plugin whose build fails keeps its old code"), then
```ts
const result = await chordPlugins.rollout([
  chordPlugins.step("server", host), workers.workers.step("workers"), surface.step("web")], built, …);
```
Worker step ships the complete set to every running child; workers reload in parallel (`packages/chord/docs/slice-10.md:216-225`). Host reload stages new code, and "a plugin whose new code fails there keeps its old code (an added one is left out)"; commit is one batch and each affected object "restarted (its old attempt finishing old work first), retried, or ended" (`packages/chord/src/host/host.ts:309-325`) — so an in-flight turn finishes on old code. Triggers: dirty state + explicit `Reload`/`npm run reload`/`reload_plugins` tool; **no automatic apply** (`src/hosts/dev.ts:1-2`).

*(c) Base/runtime code → supervised restart.* Saves are compared by content of modules each process loaded ("Poll content, not events", `dev.ts:60-67`), surfacing "Server code changed: Restart" (`dev.ts:20-25`); the supervisor SIGTERMs, SIGKILLs after 10 s, and restores running workers so "Durable resumes committed work and browsers reconnect" (`scripts/dev.mjs:8,111-126`; `docs/p2-notes.md:135-142`).

**Still manual:** base/`src`+package changes (restart), launcher/TUI bundle (`/reload` creates a fresh worker, `p2-notes.md:286`), supervisor/config-of-the-supervisor changes ("relaunching `npm run dev`", `p2-notes.md:145-148`), contract/state changes needing Chord version bumps (`:138-139`), telemetry flag "read once here (a change needs a restart)" (`server.ts:186-187`).

## Clever things to copy for an always-on agent host

1. **Watch-then-load generation counter** (`observe.ts`): no missed events, no lost updates, free coalescing — the single best fix for "edit during reload".
2. **Snapshot-diff watchers with polling fallback** (`node-watch.ts`): content/mtime/ino diffs make atomic saves, renames, deleted-and-recreated dirs and editor temp files all behave; 50 ms debounce; recovers by switching mode rather than dying.
3. **Read-once-more-before-reporting** (`retrying` flag, 200 ms) — kills the "half-written JSON/prompt broke my agent" class entirely, and pairs with *keep last valid + surface error*, never keep-broken.
4. **Fingerprint gating** so a save that changes nothing costs no rebuild — this is what makes watching `prompts/` and `AGENTS.md` cheap enough to always do instead of needing a manual restart.
5. **Two-tier apply: cheap content (prompts/skills/settings) hot, code explicit.** Dirty marks are a *state*, applies are explicit and atomic, and a failed build rolls out nothing (`applyPlugins`).
6. **Generation-bound lookups** (`Proxy` binding to an immutable config generation) — lets config change mid-stream without corrupting an in-flight request.

| thing | watched? | reload mechanism | file:line |
|---|---|---|---|
| global + ancestor `AGENTS.md` | yes (local env only for global) | Observer reload → prompt section swap | `plugins/prompt/environment.ts:85-94` |
| skills (`<data>/skills`, `<cwd>/.pi/skills`, plugin dirs) | yes, recursive | re-scan + re-list, first-name-wins | `environment.ts:80-89`, `context-files.ts:131-156` |
| prompt templates (`<data>/prompts`, `.pi/prompts`) | yes | same load | `environment.ts:82-84` |
| settings.json / models.json / auth.json / models-store.json | yes | rebuild `MutableModels` generation, atomic swap | `plugins/models/resources.ts:76-81,212-213` |
| mcp.json, projects.json, workspaces | yes | Observer, last-valid-kept | `plugins/mcp/config.ts:165`, `plugins/projects/store.ts:15` |
| plugin code (facet files, files a facet read, root dirs) | yes, `fs.watch` per dir | mark dirty → explicit build + rollout (server, workers, web) | `chord/…/watcher.ts:1-10,348-364`, `hosts/server.ts:456-490` |
| in-flight turns on plugin reload | n/a | staged; old attempt finishes old work; failures keep old code | `chord/src/host/host.ts:309-325` |
| base/runtime code (`apps/p2/src`, packages) | content hash of loaded modules | **manual** Restart; supervisor swap, workers restored | `hosts/dev.ts:60-67`, `scripts/dev.mjs:8` |
| TUI/launcher prefs (`~/.pi/agent`, `p2-tui/prefs.json`) | yes, `fs.watch` + debounce | posts data to worker, hot | `src/hosts/tui-local-preferences.ts:158-180` |
| telemetry on/off | no | manual restart (read once) | `hosts/server.ts:186-187` |
| supervisor / deps / packages | no | manual relaunch of `npm run dev` | `docs/p2-notes.md:145-148` |

## Ultimate

Agent completed in 130.6s (53 tool uses, 83.7k token).

## 1. Skill loading

**Discovery is Ultimate's own, not Pi's resource loader.** `projectSkills` builds an ordered layer list and loads each folder independently:

```ts
// server/skills.ts:25-39
const layers: [string, SkillScope][] = [
  [join(host.ultimateRoot, 'skills'), 'clone'],
  [join(cwd, '.pi/skills'), 'project'],
  [join(host.userHome, '.ultimate/skills'), 'user'],
  ...(trusted ? [[join(host.projectRoot, '.agents/skills'), 'project'],
                 [join(host.projectRoot, '.ultimate/skills'), 'project']] : []),
]
```

Order is clone → `.pi/skills` → `~/.ultimate/skills` → (only once the project is trusted, `server/project-setup.ts` gate) `.agents/skills` → `.ultimate/skills`. Later wins: Pi keeps the first same-name skill, so Ultimate re-inserts to move the winner to its scope's position and records what it overrode (`server/skills.ts:44-52`, `byName.delete(skill.name)` / `byName.set(...)` with `overrides: [...earlier.overrides, earlier.filePath]`). Missing folders are filtered out because "Pi warns about each missing one" (`server/skills.ts:40`). `loadSkills({ ..., includeDefaults: false })` — Pi's own `~/.pi/agent/skills` and `~/.agents/skills` are deliberately not read (`docs/settings.md:11-16`).

**When re-read: every request, no cache.** `host.skills(cwd)` is a thin call into `projectSkills` each time (`server/harness.ts:199`), and it is consumed fresh by the prompt section (`extensions/prompt/server.ts:330-339`) which pi-durable re-renders on each run (`node_modules/@earendil-works/pi-durable/dist/harness/generation.js:84`). So editing a `SKILL.md` (or adding one) shows up on the next turn with no reload. Info-tab listing also re-reads on each refresh (`server/system.ts:142`).

**Reaching the model:** name + description + absolute path only, via Pi's `formatSkillsForPrompt` — `"Use the read tool to load a skill's file when the task matches its description."` plus `<available_skills><skill><name/><description/><location/></skill>` (`node_modules/@earendil-works/pi-coding-agent/dist/core/skills.js:278-303`); `disable-model-invocation` skills are filtered from the list. Full bodies arrive only through the `read` tool, or through the slash command: `/skill:name args` is expanded server-side at submit into a `<skill name=… location=…>` block plus the request (`server/api.ts:629-637` → `server/skills.ts:61-70`, reading the file at submit time, so it is always current).

**Dedupe** is the name map above; there is no body caching at all.

## 2. Hot reload

**Mechanism:** Vite's watcher (chokidar-based) for the in-process parts, plain `node:fs.watch` for the supervisor. Ultimate keeps Vite in middleware mode with `hmr: false` purely as a module graph + watcher (`server/main.ts:95-105`); a `vite.config.ts` change calls `vite.restart()` (`server/main.ts:110-113`).

**Watched + what happens:**
- `extensions/**` (builtin, `~/.ultimate`, `<project>/.ultimate`), `lib/`, extension settings files: facet reload. Change events map through Vite's module graph importers to the affected extensions, invalidate them, and re-`ssrLoadModule` only those (`server/extensions.ts:734-760`). Reloads are serialized on one chain so they never interleave (`server/extensions.ts:474-484`), and a facet that fails to load gets `record.server.error = String(error)` while the previous registry content keeps serving (`server/extensions.ts:659-668`). Tool calls already running keep the old extension object; the registry publishes a new array (`node_modules/@earendil-works/pi-durable/dist/harness/registry.js:58-64`).
- `web/**`, `web.tsx`, extension `api.ts`: production bundle rebuild, debounced 150 ms, only while a page is open (`server/web.ts:270-274`); a broken `web.tsx` is left out with an error card, other failures keep the last bundle.
- `settings.json` (user + project): `reloadSettings()` reloads only enabled/disabled/path-changed extensions plus those exporting `reloadOnSettings` (`server/extensions.ts:697-720`).
- Skills dirs and the clones root: `server/system.ts:177-185` re-reads system info so the Info tab and `skillInfo` change live, and `watchRoots` watches missing roots through the nearest existing ancestor without churning on siblings (`server/watch-roots.ts:11-38`).
- `AGENTS.md` / prompts / `agents/*.md`: not watched. Instead each `beforeInput` hook hashes them and injects a note: `Instructions changed: …; your system prompt now carries the new text` (`extensions/prompt/server.ts:150-197`, digests in the `SeenBuild` doc).
- `server/`, `shared/`: no in-process reload. `system.ts` only marks `coreStale` (`server/system.ts:157-160`); the agent calls the `restart` tool.

**The swap (the clever part).** `requestSwap` asks the supervisor, which runs `tsc --noEmit -p tsconfig.swap.json` **first** (`bin/ultimate.ts:344-360`), then boots a second child (`fork`, `ULTIMATE_GENERATION` bumped, `bin/ultimate.ts:282-297`) and waits for `prepared`. Only then does the old child get `swap-result ok` and run its `approved(generation)` callback — a durable memo recording "restarting to generation N, build X" (`extensions/self/server.ts:98-110`); the acknowledgement is sent *after* the memo commits (`server/supervisor-protocol.ts:47-58`). Then the supervisor sets `active = undefined` (new connections are paused into `pending`, not dropped — `bin/ultimate.ts:100-110,168-172`), sends `release` to the old child (which closes the harness and its storage lock, `server/main.ts:250-258`), then `go` to the new one, which acquires the storage lock and resumes work from the last checkpoint. On any failure it kills the new child and either refuses (`swap-result ok:false`) or, if the old one already released, sends `reacquire` with the error so the old generation re-opens and serves, surfacing `activationError` in system info (`bin/ultimate.ts:414-436`). A crashed child retries with backoff, then serves a 503 crash page and retries on changes to `server/`, `shared/`, `extensions/`, `.ultimate/` (`bin/ultimate.ts:446-500`).

**Still needs a manual restart:** packages (`patches/`, `pnpm-lock.yaml` — the update extension installs then triggers `restart`), Pi settings files (`docs/settings.md:43`: "Pi's settings files are read when the server starts"), `~/.pi/agent` model/auth config, and core code until someone calls `restart`.

## Worth copying for Pivot

- **Hash-file digests per conversation, not watchers, for prompts/config**: inject "Instructions changed: …" on the next turn — removes Pivot's manual restart for prompt files and JSON config.
- **Read skills/settings on every request, never cache**; override by re-insertion with recorded `overrides`.
- **Prepare-then-release swap with a durable pre-ack memo**, a storage-lock handoff, and `reacquire` rollback on the old generation.
- **Typecheck before boot** and **pause, don't drop, sockets across the gap**.
- **Per-section prompt patching**: unchanged sections aren't re-sent, so a per-request skills section doesn't blow the prompt cache.

| Thing | Watched? | Reload mechanism | file:line |
|---|---|---|---|
| skills dirs | yes (system info only) | re-read per request; no cache | server/system.ts:177-184, extensions/prompt/server.ts:330 |
| `AGENTS.md`, `agents/*.md`, docs | no | digest compare per input → note | extensions/prompt/server.ts:150-197 |
| `extensions/**`, `lib/` | yes (Vite watcher) | targeted `ssrLoadModule` re-install | server/extensions.ts:734-760 |
| `web.tsx` / `web/` | yes | 150 ms debounced bundle rebuild | server/web.ts:270-274 |
| `settings.json` | yes | `reloadSettings()` selective reload | server/extensions.ts:697-723 |
| `server/`, `shared/` | yes (flags stale only) | typecheck → fork 2nd child → memo-ack → release → go | bin/ultimate.ts:344-445 |
| `vite.config.ts` | yes | `vite.restart()` | server/main.ts:110-113 |
| packages/lockfile | yes | install, then `restart` via stale-load listener | extensions/update/server.ts:92-110 |
| Pi settings, auth/models | no | manual restart ("read when the server starts") | docs/settings.md:43 |
