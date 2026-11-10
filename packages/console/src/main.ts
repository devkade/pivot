import { join } from "node:path";
import { CONFIG_EXIT_CODE, ConfigError, configPath, loadConsoleConfig, pivotPaths, stateDirOf } from "@pivot/host";
import { identityOf } from "./identity.ts";
import { startConsoleServer } from "./server.ts";

function argOf(name: string): string | undefined {
  const flag = `--${name}`;
  const args = process.argv.slice(2);
  const at = args.indexOf(flag);
  if (at >= 0) return args[at + 1];
  const eq = args.find((arg) => arg.startsWith(`${flag}=`));
  return eq?.slice(flag.length + 1);
}

function flagOf(name: string): boolean {
  return process.argv.slice(2).includes(`--${name}`);
}

// Settings (config.json's `console` block) first, flags override. A missing settings file is not an error (a dev with no settings
// must still get a working console on the default port); an invalid one is, and exits like the host's own CLIs.
const settings = await (async () => {
  try {
    return await loadConsoleConfig();
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    console.error(`pivot console: ${error.message}`);
    process.exit(CONFIG_EXIT_CODE);
  }
})();

const port = (() => {
  const raw = argOf("port");
  if (raw === undefined) return settings.port;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0 || value > 65535) throw new Error(`--port must be an integer port, got "${raw}"`);
  return value;
})();

const paths = pivotPaths(process.env);
const identity = identityOf(paths, settings.instance);
const stateDir = stateDirOf(paths.botDir);
const socketPath = argOf("socket") ?? join(stateDir, "operator.sock");
const tailscale = flagOf("tailscale") ? true : flagOf("no-tailscale") ? false : settings.tailscale.enabled;
const allow = argOf("allow")
  ?.split(",")
  .map((login) => login.trim())
  .filter((login) => login.length > 0) ?? settings.tailscale.allow;

const server = await startConsoleServer({ port, socketPath, tailscale, allow, identity, log: (line) => console.log(line) }).catch((error: unknown) => {
  if ((error as NodeJS.ErrnoException).code === "EADDRINUSE") {
    console.error(`pivot console: port ${port} is already in use; change console.port in ${configPath()}`);
    process.exit(1);
  }
  throw error;
});

// Node's default SIGINT/SIGTERM handling exits without running `close`, which would leave an adopted or created
// Tailscale Serve mapping behind; close the console explicitly so its teardown (tailnet included) always runs.
let closing: Promise<void> | undefined;
const shutdown = (): void => {
  closing ??= server.close();
  void closing.then(() => process.exit(0));
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
