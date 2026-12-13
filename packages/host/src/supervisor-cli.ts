import { execFile, fork } from "node:child_process";
import { existsSync, readFileSync, watch } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { buildPage, discardPage, publishPage, stagePage } from "./console-page.ts";
import { installOwedNow } from "./update/plan.ts";
import { logRotationOf, rotateLog } from "./log-rotate.ts";
import { CONFIG_PATH, LOG_DIR, SUPERVISOR_PAUSE_PATH, UPDATE_HOLD_PATH } from "./paths.ts";
import { createPortProxy, type PortProxy } from "./proxy.ts";
import type { ChildProcess } from "./supervisor-child.ts";
import { createSupervisor } from "./supervisor.ts";
import { isChildMessage, PROCESS_START_ENV, type ProcessStart } from "./supervisor-protocol.ts";
import { logStamp } from "./log-stamp.ts";
import { keepTailnet, publicPortOf, TAILNET_ENV, tailnetSettingsOf, type TailnetKeeper, type TailnetSettings } from "./tailnet.ts";

// What launchd (and `pnpm start`) runs: the supervisor around main.ts. See supervisor.ts for what it does.
const REPO = fileURLToPath(new URL("../../../", import.meta.url));
const MAIN = fileURLToPath(new URL("./main.ts", import.meta.url));
const PAGE_DIR = join(REPO, "packages/console/dist");
const installed = existsSync(join(REPO, "pivot-release.json"));

const stamp = (line: string): string => `${logStamp()} ${line}`;

function run(command: string, args: readonly string[]): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    execFile(command, [...args], { cwd: REPO, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) =>
      resolve({ ok: error === null, output: `${stdout}${stderr}` }),
    );
  });
}

// The `server.*` keys the supervisor itself needs, read as plain JSON: config.ts validates the file for the
// process that uses it, and the supervisor imports nothing that changes with the API (check-deps B12). A file it
// cannot read leaves the defaults, and the child exits 78 on it a moment later with the real message.
// The port rule is tailnet.ts's, the one config.ts's loader asks too, so the port Serve names and the port the
// settings mean can never disagree.
function serverSettings(path: string): { enabled: boolean; port: number; maxPending?: number; tailscale: TailnetSettings } {
  try {
    const server = (JSON.parse(readFileSync(path, "utf8")) as { server?: Record<string, unknown> }).server ?? {};
    return {
      enabled: server.enabled !== false,
      port: publicPortOf(server) ?? 0,
      ...(typeof server.maxPending === "number" ? { maxPending: server.maxPending } : {}),
      tailscale: tailnetSettingsOf(server),
    };
  } catch {
    return { enabled: true, port: 0, tailscale: { enabled: false } };
  }
}

const CONFIG_FILE = process.env.PIVOT_CONFIG || CONFIG_PATH;
const settings = serverSettings(CONFIG_FILE);

// Keys among `settings` that have changed on disk since this process started: only a supervisor restart re-reads
// them. Compared at the moment of a swap, so a settings click or a core change surfaces what it cannot apply.
function restartOnlySettingsChanged(): string[] {
  const now = serverSettings(CONFIG_FILE);
  const changed: string[] = [];
  if (now.port !== settings.port) changed.push("server.port");
  if (now.maxPending !== settings.maxPending) changed.push("server.maxPending");
  if (now.tailscale.enabled !== settings.tailscale.enabled) changed.push("server.tailscale.enabled");
  if (JSON.stringify(now.tailscale.allow) !== JSON.stringify(settings.tailscale.allow)) changed.push("server.tailscale.allow");
  return changed;
}
// A stop that arrives while the port and the tailnet are still being set up waits for them: the tailnet's first attempt
// publishes the Serve mapping before keepTailnet resolves, and only the teardown below removes it. Node's default
// SIGTERM would end the process with the mapping still published.
let stopRequested: string | undefined;
let stopNow: ((signal: string) => void) | undefined;
const requestStop = (signal: string): void => {
  if (stopNow !== undefined) stopNow(signal);
  else stopRequested ??= signal;
};
process.once("SIGTERM", () => requestStop("SIGTERM"));
process.once("SIGINT", () => requestStop("SIGINT"));

let proxy: PortProxy | undefined;
if (settings.enabled) {
  try {
    proxy = await createPortProxy({
      port: settings.port,
      ...(settings.maxPending === undefined ? {} : { maxPending: settings.maxPending }),
      log: (line) => console.log(stamp(line)),
      logError: (line) => console.error(stamp(line)),
    });
  } catch (error) {
    console.error(stamp(`pivot-supervisor: the public port could not be bound: ${error instanceof Error ? error.message : String(error)}`));
    process.exit(78);
  }
}

// Published once the proxy holds the port, because Serve points at that port and the proxy outlives every generation.
// A failure keeps its hint in the log and leaves Pivot serving on loopback; it never stops the start. One Tailscale
// clears on its own (after a reboot it starts later than this agent) is tried again, and the generation serving by
// then is swapped for one that carries the authority.
const tailnet: TailnetKeeper | undefined =
  proxy === undefined
    ? undefined
    : await keepTailnet({
        enabled: settings.tailscale.enabled,
        ...(settings.tailscale.allow === undefined ? {} : { allow: settings.tailscale.allow }),
        port: proxy.port,
        log: (line) => console.log(stamp(line)),
        delay: (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref()),
        onReady: () => supervisor.requestSwap("the tailnet is up"),
      });

function spawnMain(start: ProcessStart): ChildProcess {
  // The public port is the supervisor's; a generation binds a loopback port of its own that only the proxy connects to.
  const child = fork(MAIN, [], {
    cwd: REPO,
    stdio: ["ignore", "inherit", "inherit", "ipc"],
    env: {
      ...process.env,
      [PROCESS_START_ENV]: JSON.stringify(start),
      ...(proxy === undefined
        ? {}
        : {
            PIVOT_PUBLIC_PORT: String(proxy.port),
            ...(tailnet?.current.authority === undefined ? {} : { [TAILNET_ENV]: JSON.stringify(tailnet.current.authority) }),
          }),
    },
  });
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

// What a change must pass before the running process is swapped. In a checkout the page is built beside `dist/` and
// published only after the config check, so a change that fails any step leaves the page a person has open as it was.
const paused = () => existsSync(SUPERVISOR_PAUSE_PATH) || existsSync(UPDATE_HOLD_PATH);

async function gate(build = true): Promise<{ ok: boolean; output: string }> {
  let staged: string | undefined;
  if (!installed) {
    const types = await run(process.execPath, [join(REPO, "node_modules/typescript/bin/tsc"), "-p", "tsconfig.json"]);
    if (!types.ok) return { ok: false, output: `type check failed:\n${types.output}` };
    const pageTypes = await run(process.execPath, [join(REPO, "node_modules/typescript/bin/tsc"), "-p", "packages/console/tsconfig.json"]);
    if (!pageTypes.ok) return { ok: false, output: `console type check failed:\n${pageTypes.output}` };
    if (build) {
      const built = await stagePage(REPO);
      if (!built.ok || built.dir === undefined) return { ok: false, output: `console build failed:\n${built.output}` };
      staged = built.dir;
    }
  }
  const config = await run(process.execPath, [join(REPO, "packages/host/src/cli/check-config-cli.ts")]);
  if (!config.ok) {
    if (staged !== undefined) await discardPage(staged);
    return { ok: false, output: `check-config failed:\n${config.output}` };
  }
  if (staged !== undefined) {
    if (paused()) {
      await discardPage(staged);
      return { ok: false, output: "checkout paused before Console publication" };
    }
    try {
      await publishPage(staged, PAGE_DIR);
    } catch (error) {
      return { ok: false, output: `console page could not be published: ${error instanceof Error ? error.message : String(error)}` };
    }
  }
  return { ok: true, output: "" };
}

const supervisor = createSupervisor({
  spawn: spawnMain,
  ...(proxy === undefined ? {} : { proxy }),
  gate,
  ...(installed ? {} : { installOwed: () => installOwedNow(REPO) }),
  // Two markers mean the same thing here: a deploy holds the tree, or an installed update waits for the person's restart.
  paused,
  restartOnlySettingsChanged,
  delay: (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref()),
  log: (line) => console.log(stamp(line)),
  logError: (line) => console.error(stamp(line)),
});

const watcher = installed ? undefined : watch(REPO, { recursive: true }, (_event, file) => {
  if (file) supervisor.changed(relative(REPO, join(REPO, file.toString())).split(sep).join("/"));
});
watcher?.on("error", (error) => console.error(stamp(`pivot-supervisor: the file watcher failed (${error.name}); changes are no longer applied`)));

let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  console.log(stamp(`pivot-supervisor: ${signal}, closing`));
  watcher?.close();
  await supervisor.stop();
  await tailnet?.close();
  await proxy?.close();
  process.exit(0);
}
stopNow = (signal) => void shutdown(signal);

// The log files launchd writes for this supervisor grow for ever without this: at start and hourly (a schedule), each one
// past `logs.maxBytes` is copied aside and emptied (log-rotate.ts). The settings are read each time, as plain JSON.
const LOG_ROTATE_EVERY_MS = 60 * 60 * 1000;
async function rotateLogs(): Promise<void> {
  let root: unknown;
  try {
    root = JSON.parse(readFileSync(CONFIG_FILE, "utf8"));
  } catch {
    root = {};
  }
  const rotation = logRotationOf(root);
  for (const name of ["pivot.out.log", "pivot.err.log"]) {
    try {
      if (await rotateLog(join(LOG_DIR, name), rotation)) console.log(stamp(`pivot-supervisor: rotated ${name} (over ${rotation.maxBytes} bytes, keeping ${rotation.keep})`));
    } catch (error) {
      console.error(stamp(`pivot-supervisor: could not rotate ${name}: ${error instanceof Error ? error.message : String(error)}`));
    }
  }
}
void rotateLogs();
setInterval(() => void rotateLogs(), LOG_ROTATE_EVERY_MS).unref();
// The settings reload (models, thinking level, maxTurns) is main.ts's own; pass it on.
process.on("SIGHUP", () => supervisor.signal("SIGHUP"));

if (stopRequested !== undefined) void shutdown(stopRequested);
else {
  if (!installed) {
    const built = await buildPage(REPO);
    if (!built.ok) console.error(stamp(`pivot-supervisor: the console page did not build; the page will not load until it does\n${built.output.trim()}`));
  }
  supervisor.start();
}
