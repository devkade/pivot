import { homedir } from "node:os";
import { join } from "node:path";

// State lives in ~/.pivot/bot/, Executor work in ~/.pivot/agent/ (contract section 6).
export const BOT_DIR = join(homedir(), ".pivot", "bot");
export const AGENT_DIR = join(homedir(), ".pivot", "agent");
export const AUTH_PATH = join(BOT_DIR, "auth.json");
export const CONFIG_PATH = join(BOT_DIR, "config.json");
export const STORAGE_PATH = join(BOT_DIR, "pivot.sqlite");
export const TELEMETRY_PATH = join(BOT_DIR, "telemetry.sqlite");
export const PI_MODELS_PATH = join(homedir(), ".pi", "agent", "models.json");

// The per-user LaunchAgent (launchd does not create LOG_DIR, so install creates it).
export const LOG_DIR = join(BOT_DIR, "logs");
export const LAUNCH_AGENT_LABEL = "ai.pivot.bot";
export const LAUNCH_AGENT_PATH = join(homedir(), "Library", "LaunchAgents", `${LAUNCH_AGENT_LABEL}.plist`);
