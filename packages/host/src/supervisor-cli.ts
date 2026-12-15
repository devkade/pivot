import { type ChildProcess as Fork, execFile, fork } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, watch, type FSWatcher } from "node:fs";
import { cp, rm } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { activateDev, savedRoot } from "./update/activate.ts";
import { interruptUpdate } from "./update/request.ts";
import { gitIn } from "./panels/update-check.ts";
import { discard, owned, registerWatcher, stageRoot, withLease } from "./update/journal.ts";
import { pageApi } from "./console-page.ts";
import { checkCandidate, checkPage, checkRange, loadCandidate, publishVerified, verifiedPage } from "./update/stage.ts";
import { classifyChange, installOwedNow, planUpdate } from "./update/plan.ts";
import { logRotationOf, rotateLog } from "./log-rotate.ts";
import { CONFIG_PATH, LOG_DIR, SUPERVISOR_PAUSE_PATH, UPDATE_HOLD_PATH } from "./paths.ts";
import { createPortProxy, type PortProxy } from "./proxy.ts";
import type { ChildProcess } from "./supervisor-child.ts";
import { handoverFiles } from "./supervisor-handover.ts";
import { createSupervisor } from "./supervisor.ts";
import { isChildMessage, PROCESS_START_ENV, type ProcessStart } from "./supervisor-protocol.ts";
import { logStamp } from "./log-stamp.ts";
import { keepTailnet, publicPortOf, TAILNET_ENV, tailnetSettingsOf, type TailnetKeeper, type TailnetSettings } from "./tailnet.ts";

// What launchd (and `pnpm start`) runs: the supervisor around main.ts. See supervisor.ts for what it does.
const REPO = fileURLToPath(new URL("../../../", import.meta.url));

const git = gitIn(REPO);
const installed = existsSync(join(REPO, "pivot-release.json"));

const stamp = (line: string): string => `${logStamp()} ${line}`;

function run(cwd: string, args: readonly string[]): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, [...args], { cwd, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) =>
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
  if (now.enabled !== settings.enabled) changed.push("server.enabled");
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

let files: Awaited<ReturnType<typeof handoverFiles>> | undefined;
const staging = installed ? undefined : await stageRoot(UPDATE_HOLD_PATH);
let liveRoot = staging ? await savedRoot(staging, REPO) : REPO;
// Keep at most one dependency-only process. Never reuse it across an installation.
function installKey() {
  const inputs = ["pnpm-lock.yaml", "pnpm-workspace.yaml", "package.json", "node_modules/.pnpm/lock.yaml", "node_modules/.modules.yaml"];
  return JSON.stringify(inputs.map((path) => {
    const file = lstatSync(join(REPO, path), { throwIfNoEntry: false });
    return file && [file.ino, file.ctimeMs];
  }));
}
let spare: { child: Fork; key: string } | undefined;
function warmHost() {
  if (installed || stopping || spare) return;
  const key = installKey();
  const child = fork(join(REPO, "packages/host/src/warm-host.lazy.ts"), [], { cwd: REPO, stdio: ["ignore", "inherit", "inherit", "ipc"] });
  spare = { child, key };
  child.once("error", (error) => console.error(stamp(`pivot-supervisor: preload failed: ${error.name}`)));
  child.once("exit", () => { if (spare?.child === child) spare = undefined; });
}

function checkWarm(child: Fork): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      resolve({ ok: false, output: "configuration check timed out" });
    }, 60_000).unref();
    const failed = () => {
      clearTimeout(timeout);
      resolve({ ok: false, output: "configuration checker exited" });
    };
    child.once("exit", failed);
    child.once("message", (result: { type: string; failures: string[] }) => {
      clearTimeout(timeout);
      child.off("exit", failed);
      if (result?.type !== "checked" || !Array.isArray(result.failures)) return failed();
      resolve({ ok: !result.failures.length, output: result.failures.join("\n") });
    });
    child.send("check", (error) => { if (error) failed(); });
  });
}

function spawnMain(start: ProcessStart, recovery = false, source?: string, warm?: Fork): ChildProcess {
  // The public port is the supervisor's; a generation binds a loopback port of its own that only the proxy connects to.
  const backup = recovery ? files?.backup : undefined;
  const cwd = backup ?? source ?? (start.cause === "swap" ? REPO : liveRoot);
  const env = {
    [PROCESS_START_ENV]: JSON.stringify(start),
    PIVOT_SUPERVISOR_PROTOCOL: "1",
    ...(backup && { PIVOT_RECOVERY_ROOT: backup }),
    ...(staging && files && { PIVOT_DEV_CHECKOUT: REPO }),
    ...(proxy === undefined
      ? {}
      : {
          PIVOT_PUBLIC_PORT: String(proxy.port),
          ...(tailnet?.current.authority === undefined ? {} : { [TAILNET_ENV]: JSON.stringify(tailnet.current.authority) }),
        }),
  };
  const child = warm ?? fork(join(cwd, "packages/host/src/main.ts"), [], {
    cwd, stdio: ["ignore", "inherit", "inherit", "ipc"], env: { ...process.env, ...env },
  });
  if (warm) warm.send(env);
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
    onMessage: (listener) => child.on("message", (message: unknown) => {
      if (!isChildMessage(message)) return;
      listener(message);
      if (message.type === "activated" || (message.type === "ready" && start.cause !== "swap")) warmHost();
    }),
  };
}

const paused = () => existsSync(SUPERVISOR_PAUSE_PATH) || existsSync(UPDATE_HOLD_PATH);
const exclusive = installed ? undefined : await registerWatcher(git);
const ownChanges = new Map<string, string>();
let merging: Promise<string> | undefined;
const head = async () => (await git("rev-parse", "HEAD")).trim();

async function checkTypes(repo: string) {
  const projects = installed ? [] : ["tsconfig.json", "packages/console/tsconfig.json"];
  return Promise.all(projects.map(async (project, index) => {
    const cache = staging && repo === REPO ? ["--incremental", "--tsBuildInfoFile", join(staging, `types-${index}.tsbuildinfo`)] : [];
    const types = await run(repo, [join(repo, "node_modules/typescript/bin/tsc"), "-p", project, ...cache]);
    return types.ok ? "" : `type check failed (${project}):\n${types.output}`;
  }));
}

let warming: Promise<unknown> | undefined;
async function checks(repo: string, worker?: Fork) {
  await warming;
  const [types, config] = await Promise.all([checkTypes(repo), worker ? checkWarm(worker) : run(repo, [join(repo, "packages/host/src/cli/check-config-cli.ts")])]);
  const output = [...types, config.ok ? "" : `check-config failed:\n${config.output}`].filter(Boolean).join("\n");
  return { ok: !output, output };
}

async function gate(build = true, reason = "", restart = !!reason) {
  let cleanup: (() => Promise<void>) | undefined;
  try {
    if (installed) return await checks(REPO);
    const root = await stageRoot(UPDATE_HOLD_PATH);
    const request = /^update (\S+) ([a-f0-9]{64})$/.exec(reason);
    const job = request?.[1] && request[2] ? await loadCandidate(root, request[1], request[2]) : undefined;
    if (job) cleanup = () => discard(root, job.id).catch((error) => console.error(stamp(String(error))));
    const source = job ? await checkCandidate(root, job) : REPO;
    const target = job?.target ?? await head();
    let changes: string[] = [];
    if (!job && files?.version && files.version !== target) {
      const paths = (await git("diff", "--name-only", "--no-renames", "-z", files.version, target)).split("\0");
      const plan = planUpdate({ source: "watcher", paths, active: { installOwed: false }, target: {} });
      if (plan.blocks.length) throw new Error(`change held (${plan.blocks.join(", ")})`);
      build ||= plan.needs.includes("console");
      changes = paths.filter(Boolean);
    }
    let spawn: ((start: ProcessStart) => ChildProcess) | undefined;
    let worker: Fork | undefined;
    // A rejected candidate consumed the spare. On retry, start its replacement
    // alongside type checking so configuration and startup still share imports.
    if (!job && restart) warmHost();
    if (!job && restart && spare) {
      const { child, key } = spare;
      spare = undefined;
      if (child.connected && key === installKey()) {
        worker = child;
        let used = false;
        spawn = (start) => {
          if (!child.connected || key !== installKey()) throw new Error("preloaded dependencies changed");
          used = true;
          return spawnMain(start, false, undefined, child);
        };
        cleanup = async () => {
          if (!used) child.kill();
          warmHost();
        };
      } else child.kill();
    }
    if (!job && restart && files) {
      const discardCopy = files.stage(target);
      const discardWorker = cleanup;
      cleanup = async () => { await discardWorker?.(); await discardCopy(); };
    }
    const result = await checks(job?.install === "unchanged" ? REPO : source, worker);
    if (!result.ok) {
      await cleanup?.();
      return result;
    }
    const page = job ? job.page : build ? await verifiedPage(root, REPO, target) : undefined;
    const api = page && pageApi(readFileSync(join(await checkPage(root, source, target, page), "index.html"), "utf8"));
    if (job) {
      await withLease(git, Date.now, async (check) => {
        await checkCandidate(root, job);
        await checkRange(git, job);
        await exclusive?.();
        if (await installOwedNow(REPO)) throw new Error("checkout dependencies changed");
        const files = await git("diff", "--name-only", "--no-renames", "-z", job.base, target);
        await check();
        if (paused()) throw new Error("checkout paused");
        for (const file of files.split("\0")) if (file) ownChanges.set(file, target);
        if (job.base !== target) {
          merging = git("merge", "--ff-only", target);
          try {
            await merging;
          } finally {
            merging = undefined;
          }
        }
      });
    }
    return {
      ok: true, output: "", target, ...(api && { api }), ...(job && { requestId: job.id }),
      changes, ...(page && { pageHashes: page.hashes }), ...(spawn && { spawn }), ...(cleanup && { discard: cleanup }),
      current: async () => target === await head(),
      async publish(stillCurrent: () => boolean, replacing?: boolean) {
        await withLease(git, Date.now, async (assertOwner) => {
          const check = async () => {
            if (job) {
              await owned(root, job.id);
              await checkRange(git, { ...job, base: target });
            }
            await assertOwner();
            if (target !== await head() || paused() || !stillCurrent()) throw new Error("checkout changed or paused");
          };
          if (page) await publishVerified(root, REPO, target, page, check, replacing ? REPO : liveRoot);
          else {
            await check();
            if (replacing && liveRoot !== REPO) await cp(join(liveRoot, "packages/console/dist"), join(REPO, "packages/console/dist"), { recursive: true });
          }
        });
      },
    };
  } catch (error) {
    await cleanup?.();
    return { ok: false, output: String(error) };
  }
}

function fileVersion(path: string): string | undefined {
  try {
    const stat = lstatSync(join(REPO, path), { bigint: true, throwIfNoEntry: false });
    if (stat?.isFile()) return `${stat.ino}:${stat.ctimeNs}:${stat.mtimeNs}:${stat.size}`;
  } catch {
    // A missing or unreadable file must reach the gate.
  }
  return undefined;
}

const supervisor = createSupervisor({
  ...(process.platform === "darwin" && { fileVersion }),
  spawn: spawnMain,
  async applied(paths) {
    if (!paths.size || !files || liveRoot !== REPO) return false;
    const target = files.version;
    if (![...paths].every((path) => ownChanges.get(path) === target)) return false;
    return target === await head() && !(await git("status", "--porcelain", "--", ...paths));
  },
  ...(staging && exclusive && { devUpdate: activateDev({
    root: staging, git, checks, paused, exclusive, live: () => liveRoot, version: () => files?.version,
    activated(source) { liveRoot = source; },
    async advance(paths, target) {
      for (const path of paths) ownChanges.set(path, target);
      merging = git("merge", "--ff-only", target);
      try { await merging; } finally { merging = undefined; }
    },
  }) }),
  ...(installed ? {} : { handover: {
    get backup() { return files?.backup ?? UPDATE_HOLD_PATH; },
    get version() { return files?.version ?? ""; },
    async refresh(source) {
      try {
        await files?.refresh?.(source ?? REPO);
      } catch (error) {
        files = undefined;
        throw error;
      }
    },
    async record(...args) {
      if (!files) throw new Error("no saved generation");
      const previous = files.backup;
      await files.record(...args);
      if (args[0] === "restored") liveRoot = files.backup;
      if (args[0] === "active" && !args[2].source && staging && previous !== files.backup) {
        if (args[2].target) for (const path of args[2].changes ?? []) ownChanges.set(path, args[2].target);
        liveRoot = REPO;
        await rm(join(staging, "active"), { force: true });
      }
    },
    async compatible(...args) {
      if (!files?.compatible) throw new Error("no saved generation");
      return files.compatible(...args);
    },
    async probe(...args) {
      if (!files) throw new Error("no saved generation");
      await files.probe(...args);
    },
  } }),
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

function changed(path: string) {
  const target = ownChanges.get(path);
  if (!target) supervisor.changed(path);
  else void Promise.resolve(merging).then(() => Promise.all([head(), git("status", "--porcelain", "--", path)])).then(([current, status]) => {
    if (current !== target || status) {
      ownChanges.delete(path);
      supervisor.changed(path);
    }
  }, () => supervisor.changed(path));
}

// On macOS a recursive directory watch can report replacements but miss writes to an existing
// inode. Watch Console inputs directly too. A replacement rebinds the watch to the new inode.
const inputs = new Map<string, { watcher: FSWatcher; inode: number; modified: number }>();
function consoleInput(path: string): boolean {
  const file = join(REPO, path);
  const previous = inputs.get(path);
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (previous && stat?.ino === previous.inode) {
    if (previous.modified === stat.mtimeMs) return false;
    previous.modified = stat.mtimeMs;
    return true;
  }
  previous?.watcher.close();
  inputs.delete(path);
  if (stat?.isFile()) {
    const watcher = watch(file, () => observe(path));
    inputs.set(path, { watcher, inode: stat.ino, modified: stat.mtimeMs });
    watcher.on("error", () => {
      if (inputs.get(path)?.watcher === watcher) inputs.delete(path);
      watcher.close();
    });
  }
  return true;
}

const direct = !installed && process.platform === "darwin";
const startedAt = Date.now() - process.uptime() * 1_000;
function observe(path: string, initial = false) {
  if (direct && (/^packages\/console\/(src\/|public\/|index\.html$|vite\.config\.ts$)/.test(path) || /^extensions\/[^/]+\/web\//.test(path))) {
    try {
      if (!consoleInput(path)) return;
    } catch (error) {
      console.error(stamp(`pivot-supervisor: cannot watch ${path} directly (${String(error)})`));
    }
  }
  // FSEvents can deliver an earlier checkout's entire batch after startup.
  // Ignore only existing, unchanged files that predate this supervisor.
  if (direct && !initial && classifyChange(path)) {
    try {
      const stat = lstatSync(join(REPO, path), { throwIfNoEntry: false });
      if (stat?.isFile() && stat.ctimeMs < startedAt && stat.mtimeMs < startedAt) return;
    } catch {
      // Missing metadata cannot prove that a change is stale.
    }
  }
  if (!initial) changed(path);
}
let watcher: FSWatcher | undefined;
function watchCheckout() {
  watcher = watch(REPO, { recursive: true }, (_event, file) => {
    if (file) observe(relative(REPO, join(REPO, file.toString())).split(sep).join("/"));
  });
  if (direct) {
    const web = readdirSync(join(REPO, "extensions"), { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => `extensions/${entry.name}/web`);
    for (const dir of ["packages/console/src", "packages/console/public", ...web]) {
      if (existsSync(join(REPO, dir))) for (const name of readdirSync(join(REPO, dir), { recursive: true })) observe(`${dir}/${name}`, true);
    }
    for (const name of ["index.html", "vite.config.ts"]) observe(`packages/console/${name}`, true);
  }
  watcher.on("error", (error) => console.error(stamp(`pivot-supervisor: the file watcher failed (${error.name}); changes are no longer applied`)));
}

let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  spare?.child.kill();
  console.log(stamp(`pivot-supervisor: ${signal}, closing`));
  watcher?.close();
  for (const input of inputs.values()) input.watcher.close();
  await supervisor.stop();
  await tailnet?.close();
  await proxy?.close();
  await files?.close().catch((error) => console.error(stamp(String(error))));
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
    try {
      const root = await stageRoot(UPDATE_HOLD_PATH);
      await interruptUpdate(root, "supervisor");
      const target = (await gitIn(liveRoot)("rev-parse", "HEAD")).trim();
      const page = await verifiedPage(root, liveRoot, target);
      await publishVerified(root, liveRoot, target, page, async () => {
        if (target !== (await gitIn(liveRoot)("rev-parse", "HEAD")).trim()) throw new Error("checkout changed during startup");
      });
    } catch (error) {
      console.error(stamp(`pivot-supervisor: the console page did not build: ${String(error)}`));
    }
  }
  if (!installed && !stopping) {
    try {
      // Populate the incremental caches while making the initial rollback copy.
      // Every activation still runs both checks against the selected tree.
      if (liveRoot === REPO) warming = checkTypes(REPO);
      warmHost();
      files = await handoverFiles(liveRoot, await stageRoot(UPDATE_HOLD_PATH), (await gitIn(liveRoot)("rev-parse", "HEAD")).trim(), proxy?.port, REPO, (line) => console.error(stamp(line)));
    } catch (error) {
      console.error(stamp(`pivot-supervisor: handover disabled, cannot preserve the running tree: ${String(error)}`));
    }
  }
  if (!stopping) {
    // A watcher must never launch a child before its recovery copy and dev panel exist.
    if (!installed) watchCheckout();
    supervisor.start();
  }
}
