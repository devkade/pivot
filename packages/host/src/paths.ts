import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

export interface PivotPaths {
  readonly homeDir: string;
  readonly botDir: string;
  readonly agentDir: string;
}

// PIVOT_HOME moves a whole instance (prod, dev, lab): <PIVOT_HOME>/bot and <PIVOT_HOME>/agent.
// Unset, the instance is ~/.pivot. HOME is never touched, so agent-messenger keeps its store.
export function pivotPaths(env: Readonly<Record<string, string | undefined>>, home: string = homedir()): PivotPaths {
  const override = env.PIVOT_HOME;
  const homeDir = override === undefined || override === "" ? join(home, ".pivot") : override;
  if (!isAbsolute(homeDir)) throw new Error("PIVOT_HOME must be an absolute path");
  return { homeDir, botDir: join(homeDir, "bot"), agentDir: join(homeDir, "agent") };
}

// The role split: bot/ is Main's side and holds what the person wrote by hand, agent/ is the Executors'
// side. Machine-written files sit under bot/state, so a listing of bot/ shows only the person's own files.
export function stateDirOf(botDir: string): string {
  return join(botDir, "state");
}

// Where a Ticket's Executor works. The one definition: compose.ts gives it to the built-in Executor and
// prompts.ts states it in the environment layer, so the two can never disagree.
export function ticketWorkRoot(agentDir: string): string {
  return join(agentDir, "tickets");
}

// The shell's HOME for Executor Sessions: tool caches, outside a Ticket's directory.
export function agentHomeOf(agentDir: string): string {
  return join(agentDir, "home");
}

// Found by searching upward from a Ticket's directory, as an external Executor does, and never by searching from bot/.
export function executorSkillsDirOf(agentDir: string): string {
  return join(agentDir, ".agents", "skills");
}

// Written while a host holds this state directory open (main.ts) and removed on a clean close; migrate.ts reads it
// instead of probing the deleted socket, which the host no longer opens (structure 11).
export function pidFileOf(stateDir: string): string {
  return join(stateDir, "pivot.pid");
}

export function mainPromptFileOf(botDir: string): string {
  return join(botDir, "AGENTS.md");
}

export function executorPromptFileOf(agentDir: string): string {
  return join(agentDir, "AGENTS.md");
}

// This process's own home layout, exported so the server can name which Pivot a client reached.
export const paths = pivotPaths(process.env);

export const BOT_DIR = paths.botDir;
export const AGENT_DIR = paths.agentDir;

export const STATE_DIR = stateDirOf(BOT_DIR);
export const SKILLS_DIR = executorSkillsDirOf(AGENT_DIR);

export const CONFIG_PATH = join(BOT_DIR, "config.json");

export const STORAGE_PATH = join(STATE_DIR, "pivot.sqlite");
export const TELEMETRY_PATH = join(STATE_DIR, "telemetry.sqlite");
export const PID_PATH = pidFileOf(STATE_DIR);
// Retained for callers that explicitly pause a development supervisor.
export const SUPERVISOR_PAUSE_PATH = join(STATE_DIR, "supervisor.paused");
/**
 * Set by an update that is prepared and waits for the person's own restart (update-apply.ts): while it exists the
 * supervisor applies no change from disk, so a pull's files are never swapped in behind the choice a person made.
 */
export const UPDATE_HOLD_PATH = join(STATE_DIR, "update.hold");
// The per-user LaunchAgent (launchd does not create LOG_DIR, so install creates it). Only the default instance (prod) has one.
export const LOG_DIR = join(STATE_DIR, "logs");

export const LAUNCH_AGENT_LABEL = process.env.PIVOT_LAUNCH_AGENT_LABEL ?? "ai.pivot.bot";
if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(LAUNCH_AGENT_LABEL)) throw new Error("invalid PIVOT_LAUNCH_AGENT_LABEL");
export const LAUNCH_AGENT_PATH = join(homedir(), "Library", "LaunchAgents", `${LAUNCH_AGENT_LABEL}.plist`);
