import { homedir } from "node:os";
import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { MIGRATE_COMMAND, legacyFilesOf } from "./home-layout.ts";
import { executorPromptFileOf, executorSkillsDirOf, pidFileOf, pivotPaths, stateDirOf, ticketWorkRoot } from "./paths.ts";
import { readSettingsSnapshot, writeCliSettings } from "./settings-file.ts";
import { backupDatabase, checkpointDatabase, claimHome, databaseCounts } from "./storage.ts";

// Moves a home from the flat layout to the role split, in one command. There is no period in which both
// layouts work (Q1 of .scratch/layout/decisions.md), so the old files are gone when this returns:
//   bot/pivot.sqlite, telemetry.sqlite, logs/, operator.sock  ->  bot/state/
//   bot/SOUL.md + bot/MAIN.md                                 ->  bot/AGENTS.md
//   bot/EXECUTOR.md                                           ->  agent/AGENTS.md
//   agent/                                                    ->  mode 0700, with agent/.agents/skills/ created empty
// agent/work/<id> stays where it is: an existing Ticket holds its own stored cwd and keeps using it.
// `operator.sock` named below is the old flat layout's path, from a pre-split install; the host does not open a
// socket at all any more (structure 11), so a live host's own liveness check reads its PID file instead (isHostRunning).

interface MigrateDeps {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly home?: string;
  // A host on this home would write while we move its database, so a live host refuses the migration.
  readonly isHostRunning?: (pidPath: string) => Promise<boolean>;
  // The backup directory's name; injected so a test does not depend on the clock.
  readonly stamp?: string;
  // Rewrite only settings keys, without moving instance files or opening the database.
  readonly settingsOnly?: boolean;
  readonly log: (line: string) => void;
  readonly error: (line: string) => void;
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

// Moves inside a home. A throwaway home in a test's tmpdir can sit on another filesystem, so that case is copied.
async function movePath(from: string, to: string): Promise<void> {
  try {
    await rename(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    await writeFile(to, await readFile(from));
    await rm(from, { force: true });
  }
}

export { databaseCounts } from "./storage.ts";

function describeCounts(counts: Readonly<Record<string, number>>): string {
  const parts = Object.entries(counts).map(([table, n]) => `${table} ${n}`);
  return parts.length === 0 ? "no tables" : parts.join(", ");
}

function sameCounts(a: Readonly<Record<string, number>>, b: Readonly<Record<string, number>>): boolean {
  const names = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const name of names) if (a[name] !== b[name]) return false;
  return true;
}

// The old files' text under a heading that names each one, so the person sees where every paragraph came from.
function mergePromptFiles(files: readonly { readonly path: string; readonly name: string; readonly text: string }[]): string {
  return files.map(({ name, text }) => `# From ${name}\n\n${text.trim()}\n`).join("\n");
}

async function present(sources: readonly { readonly path: string }[]): Promise<string[]> {
  const found: string[] = [];
  for (const { path } of sources) if (await exists(path)) found.push(path);
  return found;
}

// The refusal checks that must pass before anything moves. A target that already exists is the person's own text and is
// never appended to behind their back; a state file that is both old and new leaves no way to tell which one holds the
// work. The first failure is final, so at most one message comes back.
async function preflightRefusals(params: {
  readonly mainTarget: string;
  readonly executorTarget: string;
  readonly mainSources: readonly { readonly path: string; readonly name: string }[];
  readonly executorSources: readonly { readonly path: string; readonly name: string }[];
  readonly botDir: string;
  readonly stateDir: string;
  readonly candidates: readonly string[];
}): Promise<string[]> {
  const { mainTarget, executorTarget, mainSources, executorSources, botDir, stateDir, candidates } = params;
  for (const [target, sources] of [
    [mainTarget, mainSources],
    [executorTarget, executorSources],
  ] as const) {
    if (!(await exists(target))) continue;
    const beside = await present(sources);
    if (beside.length === 0) continue;
    return [`refusing: ${target} already exists beside ${beside.join(", ")}; merge them by hand, then run the migration again`];
  }
  for (const name of candidates) {
    if (!(await exists(join(botDir, name)))) continue;
    if (!(await exists(join(stateDir, name)))) continue;
    if (name.endsWith("-wal") || name.endsWith("-shm")) continue;
    return [`refusing: both bot/${name} and bot/state/${name} exist; nothing was moved. Compare them and remove the one to drop`];
  }
  return [];
}

// A host writes its PID to this file on open and removes it on a clean close (main.ts). A file naming a pid no
// process holds is a crash's leftover, not a live host, so it is checked against the process table, not just read.
async function probePidFile(pidPath: string): Promise<boolean> {
  let text: string;
  try {
    text = await readFile(pidPath, "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
  const pid = Number(text.trim());
  if (!Number.isInteger(pid) || pid <= 0) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // ESRCH: no such process, a crash's leftover file. EPERM: a process exists, owned by someone else; treat it as live.
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

// Settings keys renamed with their value unchanged, as [old, new]. The key is renamed in place, so the entries keep the
// order the person wrote them in; a file that has both is refused (migrateSettings) rather than merged.
const RENAMED_KEYS = [["plugins", "extensions"]] as const;

// Settings keys removed with nothing in their place: `prompts` (once `instructions`), whose `projects` quoted the same
// checkouts' AGENTS.md into every Executor until a Ticket named its repository as a workspace.
const REMOVED_KEYS = ["instructions", "prompts"] as const;

// The six settings-key moves config.json may need, collapsed to one pure rewrite: a maxTurns move, a skills move, the
// plugins-to-extensions rename (with the package renames), the prompts and instructions deletes, a replyGuard delete, and the socket/console drop. No I/O here;
// the caller decides whether to write the result and what to log.
function migrateConfig(root: Record<string, unknown> | undefined): { readonly config: Record<string, unknown> | undefined; readonly moved: readonly string[] } {
  let next = root;
  const moved: string[] = [];
  const executors = (next?.executors ?? undefined) as Record<string, unknown> | undefined;
  if (next !== undefined && executors !== undefined && executors.maxTurns !== undefined) {
    const builtin = (executors.builtin ?? {}) as Record<string, unknown>;
    next = { ...next, executors: { ...executors, builtin: { maxTurns: executors.maxTurns, ...builtin } } };
    delete (next.executors as Record<string, unknown>).maxTurns;
    moved.push("moved executors.maxTurns to executors.builtin.maxTurns");
  }
  for (const [from, to] of RENAMED_KEYS) {
    if (next?.[from] === undefined) continue;
    next = Object.fromEntries(Object.entries(next).map(([key, value]) => (key === from ? [to, value] : [key, value])));
    moved.push(`renamed "${from}" to "${to}"`);
  }
  for (const key of REMOVED_KEYS) {
    if (next?.[key] === undefined) continue;
    next = Object.fromEntries(Object.entries(next).filter(([name]) => name !== key));
    moved.push(`deleted "${key}"`);
  }
  // The Executor's skills are an entry now (`.scratch/agent-entries/issues/01`): `executors.builtin.skills` moves to
  // `extensions.skills.settings`, where the package's own schema validates it. Existing settings win over legacy ones.
  const builtinSkills = ((next?.executors as Record<string, unknown> | undefined)?.builtin as Record<string, unknown> | undefined)?.skills;
  if (next !== undefined && builtinSkills !== undefined && typeof builtinSkills === "object") {
    const executorsNow = { ...(next.executors as Record<string, unknown>) };
    const builtinNow = { ...(executorsNow.builtin as Record<string, unknown>) };
    delete builtinNow.skills;
    const entriesNow = { ...((next.extensions ?? {}) as Record<string, unknown>) };
    const existing = (entriesNow.skills ?? {}) as Record<string, unknown>;
    entriesNow.skills = {
      ...existing,
      package: existing.package === undefined ? "@pivot/agent-skills" : existing.package,
      settings: { ...(builtinSkills as Record<string, unknown>), ...((existing.settings ?? {}) as Record<string, unknown>) },
    };
    next = { ...next, executors: { ...executorsNow, builtin: builtinNow }, extensions: entriesNow } as Record<string, unknown>;
    moved.push("moved executors.builtin.skills to extensions.skills.settings");
  }
  // Pivot's own extension packages were renamed with the word. An entry outside the @pivot scope is someone else's
  // package name and is never touched.
  const entries = (next?.extensions ?? undefined) as Record<string, { package?: unknown }> | undefined;
  const renamedPackages: string[] = [];
  if (entries !== undefined) {
    for (const entry of Object.values(entries)) {
      if (typeof entry?.package !== "string" || !entry.package.startsWith("@pivot/plugin-")) continue;
      const renamed = entry.package.replace("@pivot/plugin-", "@pivot/extension-");
      renamedPackages.push(`${entry.package} -> ${renamed}`);
      entry.package = renamed;
    }
  }
  if (renamedPackages.length > 0) moved.push(`renamed ${renamedPackages.join(", ")}`);
  // `main.replyGuard` is gone: core never delivers a Main run's final text itself, so the guard the key configured
  // has no replacement to toggle. A main block that held nothing else goes with it.
  const mainSettings = (next?.main ?? undefined) as Record<string, unknown> | undefined;
  if (mainSettings !== undefined && mainSettings.replyGuard !== undefined) {
    const rest = { ...mainSettings };
    delete rest.replyGuard;
    const withMain = { ...next, main: rest } as Record<string, unknown>;
    if (Object.keys(rest).length === 0) delete withMain.main;
    next = withMain;
    moved.push("deleted main.replyGuard");
  }
  // The deleted socket's own toggle and the deleted console process's settings are unknown root keys now (structure 11).
  // The console's two keys that the one server took over move rather than go: its Tailscale block and its port are
  // now `server.tailscale` and `server.port`. A `server` key the person already wrote wins over the console's.
  const asRecord = next as Record<string, unknown> | undefined;
  const hadOperatorKey = asRecord?.operator !== undefined;
  const consoleSettings = asRecord?.console as Record<string, unknown> | undefined;
  if (hadOperatorKey || consoleSettings !== undefined) {
    const rest = { ...asRecord };
    delete rest.operator;
    delete rest.console;
    const server = { ...((rest.server ?? {}) as Record<string, unknown>) };
    const carried: string[] = [];
    for (const [from, to] of [
      ["tailscale", "tailscale"],
      ["port", "port"],
    ] as const) {
      if (consoleSettings?.[from] === undefined || server[to] !== undefined) continue;
      server[to] = consoleSettings[from];
      carried.push(`console.${from} to server.${to}`);
    }
    if (carried.length > 0) rest.server = server;
    next = rest;
    const names = [...(hadOperatorKey ? ["the deleted socket's settings"] : []), ...(consoleSettings === undefined ? [] : ["the deleted console's settings"])];
    moved.push(`${carried.length === 0 ? "" : `moved ${carried.join(" and ")}; `}dropped ${names.join(" and ")}`);
  }
  return { config: next, moved };
}

// How the settings phase ended: refused stops the command with code 1, done stops it with code 0, continue hands over
// to the layout moves.
type SettingsOutcome = { readonly kind: "refused"; readonly message: string } | { readonly kind: "done" } | { readonly kind: "continue" };

// The settings phase: rewrite the keys that moved or were removed (`executors.maxTurns` under `executors.builtin`
// (builtin-executor issue 04), `plugins` to `extensions`, and `prompts`, `instructions` and `main.replyGuard`, which are gone), then stop when the
// layout has nothing to do. Every rewrite is independent of the layout, so it runs even on an already-migrated home: a
// home that only has an old key still needs this command. One write keeps the file's shape when several apply.
async function migrateSettings(homeDir: string, botDir: string, deps: MigrateDeps): Promise<SettingsOutcome> {
  const configPath = join(botDir, "config.json");
  let rewritten = false;
  if (await exists(configPath)) {
    const snapshot = await readSettingsSnapshot(configPath);
    let root: Record<string, unknown> | undefined;
    try {
      root = JSON.parse(snapshot.text) as Record<string, unknown>;
    } catch {
      deps.error(`${configPath} is not valid JSON; the settings keys were left as they are`);
    }
    for (const [from, to] of RENAMED_KEYS) {
      if (root?.[from] !== undefined && root[to] !== undefined) {
        return { kind: "refused", message: `refusing: ${configPath} has both "${from}" and "${to}"; merge them into "${to}" by hand, then run the migration again` };
      }
    }
    const { config: next, moved } = migrateConfig(root);
    if (next !== undefined && moved.length > 0) {
      await writeCliSettings(configPath, next, snapshot);
      rewritten = true;
      deps.log(`step 0  ${moved.join(" and ")} in bot/config.json`);
    }
  }
  if (deps.settingsOnly === true) {
    deps.log(rewritten ? `${homeDir}: the settings keys were rewritten; the layout was left as it is` : `${homeDir}: no settings key to rewrite`);
    return { kind: "done" };
  }
  if ((await legacyFilesOf(botDir)).length === 0) {
    deps.log(`${homeDir} is already in the current layout; ${rewritten ? "only the settings keys were rewritten" : "nothing to change"}`);
    return { kind: "done" };
  }
  return { kind: "continue" };
}

export async function runMigrate(deps: MigrateDeps): Promise<number> {
  const home = deps.home ?? homedir();
  const paths = pivotPaths(deps.env ?? process.env, home);
  const { botDir } = paths;
  const stateDir = stateDirOf(botDir);
  const log = deps.log;

  if (!(await exists(botDir))) {
    log(`no home at ${paths.homeDir}; nothing to migrate`);
    return 0;
  }

  let release: (() => void) | undefined;
  try {
    if (!deps.settingsOnly) release = claimHome(botDir);
  } catch (error) {
    deps.error(`refusing: cannot establish exclusive access to ${botDir} (${String(error)})`);
    return 1;
  }
  try {
    return await migrateExclusive(deps, paths, stateDir);
  } finally {
    release?.();
  }
}

async function migrateExclusive(deps: MigrateDeps, paths: ReturnType<typeof pivotPaths>, stateDir: string): Promise<number> {
  const { botDir, agentDir } = paths;
  const log = deps.log;
  const pidPath = pidFileOf(stateDir);
  if (!deps.settingsOnly && (await (deps.isHostRunning ?? probePidFile)(pidPath))) {
    deps.error(`refusing: a Pivot host is running on ${paths.homeDir} (its PID file says so at ${pidPath}); stop it first`);
    return 1;
  }

  const settings = await migrateSettings(paths.homeDir, botDir, deps);
  if (settings.kind === "refused") {
    deps.error(settings.message);
    return 1;
  }
  if (settings.kind === "done") return 0;

  const mainTarget = join(botDir, "AGENTS.md");
  const executorTarget = executorPromptFileOf(agentDir);
  const mainSources = [
    { path: join(botDir, "SOUL.md"), name: "SOUL.md" },
    { path: join(botDir, "MAIN.md"), name: "MAIN.md" },
  ];
  const executorSources = [{ path: join(botDir, "EXECUTOR.md"), name: "EXECUTOR.md" }];
  // Every name the old layout may hold. The list is re-read at move time: a checkpoint or a read can create or remove a
  // -wal or -shm, and moving a stale list either misses a side file or fails on one that is gone.
  const candidates = ["pivot.sqlite", "pivot.sqlite-wal", "pivot.sqlite-shm", "telemetry.sqlite", "telemetry.sqlite-wal", "telemetry.sqlite-shm", "logs"];

  const refusals = await preflightRefusals({ mainTarget, executorTarget, mainSources, executorSources, botDir, stateDir, candidates });
  if (refusals.length > 0) {
    for (const refusal of refusals) deps.error(refusal);
    return 1;
  }

  const undo: string[] = [];
  let step = 0;
  const did = (what: string, undoCommand?: string): void => {
    step += 1;
    log(`step ${step}  ${what}`);
    if (undoCommand !== undefined) undo.push(undoCommand);
  };

  const stamp = deps.stamp ?? new Date().toISOString().replace(/[:.]/g, "-");
  const backupDir = join(stateDir, "backups", stamp);

  // 1. Back up every database and every instruction file first, and prove each copy before anything moves.
  const databases: string[] = [];
  for (const name of ["pivot.sqlite", "telemetry.sqlite"]) if (await exists(join(botDir, name))) databases.push(name);
  const instructionBackup = join(backupDir, "instructions");
  if (databases.length > 0 || (await present([...mainSources, ...executorSources])).length > 0) {
    await mkdir(instructionBackup, { recursive: true, mode: 0o700 });
    await chmod(join(stateDir, "backups"), 0o700);
    await chmod(backupDir, 0o700);
    await chmod(instructionBackup, 0o700);
    undo.push(`rm -rf ${backupDir}`);
  }
  for (const name of databases) {
    const source = join(botDir, name);
    const copy = join(backupDir, name);
    await checkpointDatabase(source);
    const before = databaseCounts(source);
    await backupDatabase(source, copy);
    const after = databaseCounts(copy);
    if (!sameCounts(before, after)) {
      deps.error(`refusing: the backup ${copy} does not match ${source} (${describeCounts(before)} vs ${describeCounts(after)}); nothing was moved`);
      return 1;
    }
    did(`backed up ${name} to bot/state/backups/${stamp}/ (${describeCounts(after)})`);
  }
  for (const source of [...mainSources, ...executorSources]) {
    if (!(await exists(source.path))) continue;
    await writeFile(join(instructionBackup, source.name), await readFile(source.path, "utf8"), { mode: 0o600 });
  }

  // 2. Move the machine-written files into bot/state, reading the directory again first.
  const toMove: string[] = [];
  for (const name of candidates) if (await exists(join(botDir, name))) toMove.push(name);
  if (toMove.length > 0) {
    await mkdir(stateDir, { recursive: true, mode: 0o700 });
    await chmod(stateDir, 0o700);
  }
  for (const name of toMove) {
    const from = join(botDir, name);
    const to = join(stateDir, name);
    if (!(await exists(from))) continue;
    await movePath(from, to);
    did(`moved bot/${name} to bot/state/${name}`, `mv ${to} ${from}`);
  }
  for (const name of databases) {
    did(`checked bot/state/${name} (${describeCounts(databaseCounts(join(stateDir, name)))})`);
  }
  // A leftover from a pre-structure-11 install: the host no longer opens a socket at all, so this file is never moved.
  const staleSocket = join(botDir, "operator.sock");
  if (await exists(staleSocket)) {
    await rm(staleSocket, { force: true });
    did("removed the stale bot/operator.sock (today's host opens no socket)");
  }

  // The Executors' prompt file is written into agent/ below, so a home that never had one gets it first.
  if (!(await exists(agentDir))) {
    await mkdir(agentDir, { recursive: true, mode: 0o700 });
    did("created agent/ (mode 0700)", `rmdir ${agentDir}`);
  }

  // 3. One instruction file per role, each paragraph under a heading that names the file it came from.
  for (const [target, sources] of [
    [mainTarget, mainSources],
    [executorTarget, executorSources],
  ] as const) {
    const loaded: { path: string; name: string; text: string }[] = [];
    for (const source of sources) if (await exists(source.path)) loaded.push({ ...source, text: await readFile(source.path, "utf8") });
    if (loaded.length === 0) continue;
    await writeFile(target, mergePromptFiles(loaded), { mode: 0o600 });
    for (const { path } of loaded) await rm(path, { force: true });
    const restore = loaded.map(({ path, name }) => `cp ${join(instructionBackup, name)} ${path}`).join(" && ");
    did(`wrote ${target} from ${loaded.map((l) => l.name).join(" and ")}`, `${restore} && rm ${target}`);
  }

  // 4. The Executors' side: mode 0700, and the skills directory the standard search finds from a Ticket's cwd.
  await chmod(agentDir, 0o700);
  did("set agent/ to mode 0700", `chmod 755 ${agentDir}`);
  const skillsDir = executorSkillsDirOf(agentDir);
  if (!(await exists(skillsDir))) {
    // The undo removes what this step created, so an agent/ the migration made can be removed after it.
    const created = (await exists(dirname(skillsDir))) ? skillsDir : dirname(skillsDir);
    await mkdir(skillsDir, { recursive: true, mode: 0o700 });
    did(`created ${skillsDir} (empty; an Executor finds it by searching up from its Ticket directory)`, `rm -rf ${created}`);
  }

  // 5. What the person has to do by hand.
  if (paths.homeDir === join(deps.home ?? homedir(), ".pivot")) {
    log("note  this is the default (prod) home: reinstall the LaunchAgent so its log paths follow, pnpm --filter @pivot/host run launchd install --yes");
  }
  if (await exists(join(agentDir, "work"))) {
    log(`note  ${ticketWorkRoot(agentDir)} is where new Tickets run; agent/work/ is left alone, because an existing Ticket keeps its stored cwd`);
  }

  log(`done  ${step} step${step === 1 ? "" : "s"}`);
  if (undo.length > 0) {
    log("undo (newest first):");
    for (const line of [...undo].reverse()) log(`  ${line}`);
  }
  log(`this migration is idempotent: run \`${MIGRATE_COMMAND}\` again and it reports that there is nothing to change`);
  return 0;
}
