import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

export interface PivotPaths {
  readonly botDir: string;
  readonly agentDir: string;
}

// PIVOT_HOME moves a whole instance (prod, dev, lab): <PIVOT_HOME>/bot and <PIVOT_HOME>/agent.
// Unset, the instance is ~/.pivot/bot and ~/.pivot/agent. HOME is never touched, so agent-messenger keeps its store.
export function pivotPaths(env: Readonly<Record<string, string | undefined>>, home: string = homedir()): PivotPaths {
  const override = env.PIVOT_HOME;
  if (override === undefined || override === "") return { botDir: join(home, ".pivot", "bot"), agentDir: join(home, ".pivot", "agent") };
  if (!isAbsolute(override)) throw new Error("PIVOT_HOME must be an absolute path");
  return { botDir: join(override, "bot"), agentDir: join(override, "agent") };
}

const paths = pivotPaths(process.env);

export const BOT_DIR = paths.botDir;
export const AGENT_DIR = paths.agentDir;
export const AUTH_PATH = join(BOT_DIR, "auth.json");
export const CONFIG_PATH = join(BOT_DIR, "config.json");
export const STORAGE_PATH = join(BOT_DIR, "pivot.sqlite");
export const TELEMETRY_PATH = join(BOT_DIR, "telemetry.sqlite");
export const OPERATOR_SOCKET_PATH = join(BOT_DIR, "operator.sock");

// The per-user LaunchAgent (launchd does not create LOG_DIR, so install creates it). Only the default instance (prod) has one.
export const LOG_DIR = join(BOT_DIR, "logs");
export const LAUNCH_AGENT_LABEL = "ai.pivot.bot";
export const LAUNCH_AGENT_PATH = join(homedir(), "Library", "LaunchAgents", `${LAUNCH_AGENT_LABEL}.plist`);
