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

// The role split (ADR 0014): bot/ is Main's side and holds what the operator wrote by hand, agent/ is the Executors'
// side. Machine-written files sit under bot/state, so a listing of bot/ shows only the operator's own files.
export function stateDirOf(botDir: string): string {
  return join(botDir, "state");
}

// Where a Ticket's Executor works. The one definition: compose.ts gives it to the built-in Executor and
// instructions.ts states it in the environment layer, so the two can never disagree.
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

export function mainInstructionsPathOf(botDir: string): string {
  return join(botDir, "AGENTS.md");
}

export function executorInstructionsPathOf(agentDir: string): string {
  return join(agentDir, "AGENTS.md");
}

const paths = pivotPaths(process.env);

export const HOME_DIR = paths.homeDir;
export const BOT_DIR = paths.botDir;
export const AGENT_DIR = paths.agentDir;

export const STATE_DIR = stateDirOf(BOT_DIR);
export const TICKETS_DIR = ticketWorkRoot(AGENT_DIR);
export const AGENT_HOME = agentHomeOf(AGENT_DIR);
export const SKILLS_DIR = executorSkillsDirOf(AGENT_DIR);

export const AUTH_PATH = join(BOT_DIR, "auth.json");
export const CONFIG_PATH = join(BOT_DIR, "config.json");
export const MAIN_INSTRUCTIONS_PATH = mainInstructionsPathOf(BOT_DIR);
export const EXECUTOR_INSTRUCTIONS_PATH = executorInstructionsPathOf(AGENT_DIR);

export const STORAGE_PATH = join(STATE_DIR, "pivot.sqlite");
export const TELEMETRY_PATH = join(STATE_DIR, "telemetry.sqlite");
export const OPERATOR_SOCKET_PATH = join(STATE_DIR, "operator.sock");
// The per-user LaunchAgent (launchd does not create LOG_DIR, so install creates it). Only the default instance (prod) has one.
export const LOG_DIR = join(STATE_DIR, "logs");
// deploy.sh keeps its pre-deploy copy here; machine-written, so it stays out of bot/'s own listing.
export const BACKUP_DIR = join(STATE_DIR, "backups");

export const LAUNCH_AGENT_LABEL = "ai.pivot.bot";
export const LAUNCH_AGENT_PATH = join(homedir(), "Library", "LaunchAgents", `${LAUNCH_AGENT_LABEL}.plist`);
