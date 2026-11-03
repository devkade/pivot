// Manual command, run only with the user's go-ahead: node packages/host/src/provision-auth.ts
// Copies the Pivot bot token from agent-messenger's credential file into ~/.pivot/bot/auth.json (mode 0600, Pi auth.json
// format) without printing it. No test runs this file.
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DISCORD_CREDENTIAL } from "./auth.ts";
import { AUTH_PATH } from "./paths.ts";

const BOT_ID = "1522155576123985950";
const SOURCE = join(homedir(), ".config", "agent-messenger", "discordbot-credentials.json");

let token: unknown;
try {
  token = JSON.parse(await readFile(SOURCE, "utf8"))?.bots?.[BOT_ID]?.token;
} catch {
  console.error(`provision-auth: cannot read ${SOURCE}`);
  process.exit(1);
}
if (typeof token !== "string" || token === "") {
  console.error(`provision-auth: ${SOURCE} has no token for bot ${BOT_ID}`);
  process.exit(1);
}

let existing: Record<string, unknown> = {};
try {
  existing = JSON.parse(await readFile(AUTH_PATH, "utf8"));
} catch {
  // no file yet, or unreadable: start fresh
}
await mkdir(dirname(AUTH_PATH), { recursive: true, mode: 0o700 });
await writeFile(AUTH_PATH, JSON.stringify({ ...existing, [DISCORD_CREDENTIAL]: { type: "api_key", key: token } }, null, 2) + "\n", {
  mode: 0o600,
});
await chmod(AUTH_PATH, 0o600);
console.log(`provision-auth: wrote ${AUTH_PATH} (mode 0600, credential "${DISCORD_CREDENTIAL}")`);
