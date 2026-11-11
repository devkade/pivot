import { execFile, fork } from "node:child_process";
import { existsSync, watch } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { SUPERVISOR_PAUSE_PATH } from "./paths.ts";
import { createSupervisor, type ChildProcess } from "./supervisor.ts";
import { isChildMessage } from "./supervisor-protocol.ts";

// What launchd (and `npm start`) runs: the supervisor around main.ts. See supervisor.ts for what it does.
const REPO = fileURLToPath(new URL("../../../", import.meta.url));
const MAIN = fileURLToPath(new URL("./main.ts", import.meta.url));

const stamp = (line: string): string => `${new Date().toISOString()} ${line}`;

function run(command: string, args: readonly string[]): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    execFile(command, [...args], { cwd: REPO, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) =>
      resolve({ ok: error === null, output: `${stdout}${stderr}` }),
    );
  });
}

function spawnMain(): ChildProcess {
  const child = fork(MAIN, [], { cwd: REPO, stdio: ["ignore", "inherit", "inherit", "ipc"] });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
    child.once("exit", (code, signal) => resolve({ code, signal })),
  );
  return {
    send: (message) => {
      if (child.connected) child.send(message);
    },
    kill: (signal) => {
      if (child.exitCode === null && child.signalCode === null) child.kill(signal);
    },
    exited,
    onMessage: (listener) => child.on("message", (message: unknown) => isChildMessage(message) && listener(message)),
  };
}

const supervisor = createSupervisor({
  spawn: spawnMain,
  async gate() {
    const types = await run(process.execPath, [join(REPO, "node_modules/typescript/bin/tsc"), "-p", "tsconfig.json"]);
    if (!types.ok) return { ok: false, output: `type check failed:\n${types.output}` };
    const config = await run(process.execPath, [join(REPO, "packages/host/src/check-config-cli.ts")]);
    return config.ok ? { ok: true, output: "" } : { ok: false, output: `check-config failed:\n${config.output}` };
  },
  paused: () => existsSync(SUPERVISOR_PAUSE_PATH),
  delay: (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref()),
  log: (line) => console.log(stamp(line)),
  logError: (line) => console.error(stamp(line)),
});

const watcher = watch(REPO, { recursive: true }, (_event, file) => {
  if (file) supervisor.changed(relative(REPO, join(REPO, file.toString())).split(sep).join("/"));
});
watcher.on("error", (error) => console.error(stamp(`pivot-supervisor: the file watcher failed (${error.name}); changes are no longer applied`)));

let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  console.log(stamp(`pivot-supervisor: ${signal}, closing`));
  watcher.close();
  await supervisor.stop();
  process.exit(0);
}
process.once("SIGTERM", () => void shutdown("SIGTERM"));
process.once("SIGINT", () => void shutdown("SIGINT"));
// The settings reload (models, thinking level, maxTurns) is main.ts's own; pass it on.
process.on("SIGHUP", () => supervisor.signal("SIGHUP"));

supervisor.start();
