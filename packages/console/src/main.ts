import { join } from "node:path";
import { pivotPaths, stateDirOf } from "@pivot/host";
import { DEFAULT_PORT, startConsoleServer } from "./server.ts";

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

const port = (() => {
  const raw = argOf("port");
  if (raw === undefined) return DEFAULT_PORT;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0 || value > 65535) throw new Error(`--port must be an integer port, got "${raw}"`);
  return value;
})();

const socketPath = argOf("socket") ?? join(stateDirOf(pivotPaths(process.env).botDir), "operator.sock");
const tailscale = flagOf("tailscale");
const allow = argOf("allow")
  ?.split(",")
  .map((login) => login.trim())
  .filter((login) => login.length > 0);

const server = await startConsoleServer({ port, socketPath, tailscale, allow, log: (line) => console.log(line) });

// Node's default SIGINT/SIGTERM handling exits without running `close`, which would leave an adopted or created
// Tailscale Serve mapping behind; close the console explicitly so its teardown (tailnet included) always runs.
let closing: Promise<void> | undefined;
const shutdown = (): void => {
  closing ??= server.close();
  void closing.then(() => process.exit(0));
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
