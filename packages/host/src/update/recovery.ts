// Coordinate the stopped-home recovery point and the first admission of new work.
import { accessSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, statfsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { previousStatus, trialReaders } from "./recovery.lazy.ts";
import { backupBeforeUpgrade, claimHome, databaseCounts, pendingUpgrade } from "../storage.ts";

const stores = ["pivot.sqlite", "telemetry.sqlite"];
const warning = "One-way database maintenance requires zero open Tickets (including blocked and idle). Restoring a backup may lose all records since the recovery point.";
type Phase = "checking" | "prepared" | "starting" | "resumed" | "restoring" | "restored" | "converted";
interface Recovery {
  upgrade: boolean;
  phase: Phase;
  backup: string;
  release: string;
  previous: string;
  databases: string[];
  timestamp: string;
}

function marker(state: string) { return join(state, "update-recovery.json"); }

function save(state: string, record: Recovery, phase: Phase) {
  const path = marker(state);
  writeFileSync(`${path}.tmp`, JSON.stringify({ ...record, phase }), { mode: 0o600, flush: true });
  renameSync(`${path}.tmp`, path);
}

function load(state: string): Recovery {
  return JSON.parse(readFileSync(marker(state), "utf8"));
}

function needsUpgrade(state: string) {
  return pendingUpgrade(join(state, "pivot.sqlite")) || pendingUpgrade(join(state, "telemetry.sqlite"), true);
}

/** Only the external launcher can arm a first open. Call the returned function before admitting work. */
export function beginOpen(state: string, release: string, supervised: boolean) {
  if (!existsSync(marker(state))) {
    if (needsUpgrade(state)) throw new Error(`${warning} Explicit approval and a verified backup are required before starting.`);
    return undefined;
  }
  const record = load(state);
  if (supervised && record.release === realpathSync(release) && record.phase === "resumed" && !needsUpgrade(state)) return undefined;
  if (!supervised || record.release !== realpathSync(release) || record.phase !== "starting") {
    throw new Error(`Unfinished maintenance. Check ${record.backup}. ${warning}`);
  }
  if (needsUpgrade(state) !== record.upgrade) throw new Error("schema changed after backup");
  return () => save(state, record, "resumed");
}

function requireClosed(open: readonly unknown[]) {
  if (open.length) throw new Error(`${open.length} open Tickets. ${warning}`);
}

async function rehearse(record: Recovery) {
  const { backup, previous } = record;
  const trial = join(backup, "trial");
  mkdirSync(trial, { mode: 0o700 });
  for (const name of stores) copyFileSync(join(backup, name), join(trial, name));
  if (!previous) throw new Error(`A previous release reader is required. ${warning}`);
  requireClosed((await previousStatus(previous, join(backup, "pivot.sqlite"))).open);
  await verifyResume(trial);
}

async function verifyResume(trial: string) {
  const { inspectCopy, openTelemetry } = await trialReaders();
  // Reopen the same migrated files, including the read-only Harness and all pages of live Tickets.
  for (let pass = 0; pass < 2; pass++) {
    requireClosed((await inspectCopy(join(trial, "pivot.sqlite"))).open);
    await (await openTelemetry(join(trial, "telemetry.sqlite"))).close();
    for (const name of stores) databaseCounts(join(trial, name));
  }
  if (needsUpgrade(trial)) throw new Error("copy migration did not complete");
}

function checkConsent(state: string, approved: boolean) {
  const upgrade = needsUpgrade(state);
  if (upgrade && !approved) throw new Error(`${warning} Specify --approve-migration with the selected tag.`);
  return upgrade;
}

/** Freeze the stopped home and rehearse a pending upgrade before allowing the launcher to switch. */
export async function prepareRecovery(bot: string, backup: string, release: string, previous: string, approved: boolean) {
  const state = join(bot, "state");
  const config = join(bot, "config.json");
  const releaseHome = claimHome(bot);
  try {
    if (existsSync(marker(state))) throw new Error(`Unfinished maintenance at ${marker(state)}. ${warning}`);
    const upgrade = checkConsent(state, approved);
    const databases = stores.filter((name) => existsSync(join(state, name)));
    const files = [config, ...databases.flatMap((name) => [join(state, name), join(state, `${name}-wal`)].filter(existsSync))];
    let bytes = 0;
    for (const path of files) {
      const stat = lstatSync(path);
      if (!stat.isFile()) throw new Error(`not a regular file: ${path}`);
      accessSync(path, constants.R_OK | constants.W_OK);
      bytes += stat.size;
    }
    const { bavail, bsize } = statfsSync(backup);
    if (bavail * bsize < 4 * bytes) throw new Error("insufficient space for snapshot, rehearsal and restore");
    const root = JSON.parse(readFileSync(config, "utf8"));
    const record: Recovery = { upgrade, phase: "checking", backup, release: realpathSync(release), previous, databases, timestamp: new Date().toISOString() };
    save(state, record, "checking");
    try {
      await backupBeforeUpgrade(join(state, "pivot.sqlite"), join(state, "telemetry.sqlite"), { path: config, root }, backup);
      if (upgrade) await rehearse(record);
      if (!readFileSync(config).equals(readFileSync(join(backup, "config.json")))) throw new Error("settings changed during rehearsal");
      save(state, record, "prepared");
    } catch (error) {
      renameSync(marker(state), join(backup, "refused.json"));
      throw error;
    }
  } finally { releaseHome(); }
}

/** The service is unloaded. Keep the home lease until the old reader has verified the restored files. */
export async function restoreRecovery(bot: string, backup: string, restoreLinks: () => void) {
  const state = join(bot, "state");
  const releaseHome = claimHome(bot);
  try {
    const record = load(state);
    if (record.backup !== backup || !["prepared", "starting"].includes(record.phase)) {
      throw new Error(`Automatic restore refused. A separate recovery decision is required for ${record.backup} (${record.timestamp}). ${warning}`);
    }
    save(state, record, "restoring");
    const isolated = join(backup, "isolated");
    mkdirSync(isolated, { mode: 0o700 });
    for (const name of stores) {
      for (const suffix of ["", "-wal", "-shm", "-journal"]) {
        const path = join(state, name + suffix);
        if (existsSync(path)) renameSync(path, join(isolated, name + suffix));
      }
    }
    copyFileSync(join(backup, "config.json"), join(bot, "config.json"));
    for (const name of record.databases) copyFileSync(join(backup, name), join(state, name), constants.COPYFILE_EXCL);
    restoreLinks();
    for (const name of record.databases) databaseCounts(join(state, name));
    if (record.previous && record.databases.includes("pivot.sqlite")) await previousStatus(record.previous, join(state, "pivot.sqlite"));
    save(state, record, "restored");
    renameSync(marker(state), join(backup, "recovery.json"));
  } finally { releaseHome(); }
}

/** Offline checkout conversion. The operator retains both checkouts and starts the supervisor separately. */
export async function convertCheckout(bot: string, release: string, previous: string) {
  const state = join(bot, "state");
  if (!needsUpgrade(state)) throw new Error("no pending database upgrade");
  if (existsSync(join(release, "pivot-release.json"))) throw new Error("use pivot update for an installed release");
  const parent = join(state, "backups");
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const backup = mkdtempSync(join(parent, "pre-upgrade-"));
  await prepareRecovery(bot, backup, release, previous, true);
  const unlock = claimHome(bot);
  try {
    const record = load(state);
    if (record.backup !== backup || record.phase !== "prepared" || !record.upgrade) throw new Error("maintenance changed");
    await verifyResume(state);
    save(state, record, "converted");
    renameSync(marker(state), join(backup, "recovery.json"));
  } catch (error) {
    unlock();
    await restoreRecovery(bot, backup, () => {});
    throw error;
  }
  unlock();
  return backup;
}

if (import.meta.main) {
  const [action, bot, backup, release, previous, approval] = process.argv.slice(2);
  if (!bot || !backup || !release || previous === undefined) throw new Error("missing deployment arguments");
  const state = join(bot, "state");
  const approved = approval === release;
  if (action === "check") {
    if (existsSync(marker(state))) throw new Error(`Unfinished maintenance at ${marker(state)}. ${warning}`);
    if (checkConsent(state, approved)) {
      if (!previous) throw new Error(`A previous release reader is required. ${warning}`);
      requireClosed((await previousStatus(previous, join(state, "pivot.sqlite"))).open);
    }
  } else if (action === "prepare") await prepareRecovery(bot, backup, release, previous, approved);
  else if (action === "restore") await restoreRecovery(bot, backup, () => {
    const root = join(release, "../..");
    const current = join(root, "current");
    if (previous) renameSync(join(root, ".install-lock/restore"), current);
    else if (existsSync(current)) renameSync(current, join(backup, "failed-current"));
  });
  else {
    const record = load(state);
    if (record.backup !== backup || record.release !== realpathSync(release)) throw new Error("different maintenance transaction");
    if (action === "start" && record.phase === "prepared") save(state, record, "starting");
    else if (action === "finish" && record.phase === "resumed") renameSync(marker(state), join(backup, "recovery.json"));
    else throw new Error(`unexpected recovery phase: ${record.phase}`);
  }
}
