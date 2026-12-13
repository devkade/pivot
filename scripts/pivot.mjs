#!/usr/bin/env node
// Standalone launcher: download this file from a verified commit, outside the installation.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";

const commands = {
  install: [" [vX.Y.Z] [--prepare]", "Prepare or install a stable release and its LaunchAgent"],
  update: [" [vX.Y.Z | --from <folder>] [--dry-run] [--approve-migration vX.Y.Z] | --result", "Deploy a stable release or preview the target"],
  check: [" [--tag vX.Y.Z | --json]", "Check for a newer release without changing the installation (0: current, 3: newer, 1: error)"],
  rollback: [" [--expect vX.Y.Z]", "Activate the previous release with the same checks and recovery as update"],
  uninstall: [" --yes [--stop]", "Remove the release installation and launcher; keep config and state"],
  status: [" [--install]", "Show offline status, or verify the installed release and its links", "cli/status-cli.ts"],
  version: ["", "Show the installed release and runtime minimums"],
  "--version": ["", "Alias for version"],
  start: ["", "Run the supervisor in the foreground", "supervisor-cli.ts"],
  setup: [" <entryId> [--package <name>] [--instance <name>] [--<option> <value>...]", "Configure an extension", "cli/setup-cli.ts"],
  "check-config": ["", "Validate settings and models offline", "cli/check-config-cli.ts"],
  launchd: [" [print|status|uninstall --yes]", "Manage the macOS LaunchAgent", "cli/launchd-cli.ts"],
  migrate: [" [--settings-only]", "Migrate the instance layout or only its settings", "cli/migrate-cli.ts"],
  prompts: ["", "Show the composed prompts", "cli/prompts-cli.ts"],
};
const stableTag = /^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const gitOid = /^[0-9a-f]{40}$/;
const sha256 = /^[0-9a-f]{64}$/;
const upstream = "https://github.com/devkade/pivot.git";
const githubRepo = "devkade/pivot";
const archive = "pivot-runtime.tar.gz";
const manifest = "pivot-release.json";
const minimumNode = 24;
const minimumPi = "1.5.0";
const minimumPnpm = "11";
const releaseWrites = new Set(["install", "update", "rollback", "uninstall"]);

class CliError extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}

function usage(print) {
  print("usage: pivot <command>\n");
  for (const [name, [args, summary]] of Object.entries(commands)) print(`  ${name}${args}\n    ${summary}`);
  print("  -h, --help\n    Show this help");
}

function execute(command, args, { capture = false, raw = false, cwd, env = process.env, input } = {}) {
  const result = spawnSync(command, args, {
    cwd, env, input, encoding: "utf8", maxBuffer: 16 * 1024 * 1024,
    stdio: capture ? [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] : "inherit",
  });
  if (result.error && result.error.code !== "ENOENT") throw new CliError(`${command}: ${result.error.code ?? "could not start"}`);
  return { code: result.status ?? (result.error ? 127 : 1), output: raw ? result.stdout : result.stdout?.trimEnd() ?? "", error: result.stderr?.trimEnd() ?? "" };
}

function mustRun(command, args, options) {
  const result = execute(command, args, options);
  if (result.code !== 0) throw new CliError(result.error || `${command} exited with status ${result.code}`, result.code);
  return result.output;
}

function releaseArgs(name, args) {
  const flag = name === "update" ? "--dry-run" : "--prepare";
  let requested;
  let from;
  let preview = false;
  let approval;
  let pin;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (name === "update" && arg === "--pin" && !pin && args[i + 1]) pin = args[++i];
    else if (arg === flag && !preview) preview = true;
    else if (name === "update" && arg === "--approve-migration" && !approval && stableTag.test(args[i + 1])) approval = args[++i];
    else if (name === "update" && arg === "--no-restart") {
      throw new CliError("--no-restart is not supported: activation must stop the service before migrating settings and checking readiness", 2);
    } else if (name === "update" && arg === "--from" && from === undefined && args[i + 1] && !args[i + 1].startsWith("--")) {
      from = resolve(args[++i]);
    } else if (stableTag.test(arg) && requested === undefined) requested = arg;
    else throw new CliError(`usage: pivot ${name}${commands[name][0]}`, 2);
  }
  if (from && requested) throw new CliError("choose a release tag or --from, not both", 2);
  if (pin && (!requested || preview || approval)) throw new CliError("invalid release pin arguments", 2);
  return { requested, from, preview, approval, pin };
}

function optionalTag(name, flag, args) {
  if (!args.length) return undefined;
  if (args.length === 2 && args[0] === flag && stableTag.test(args[1])) return args[1];
  throw new CliError(`usage: pivot ${name}${commands[name][0]}`, 2);
}

function newerTag(target, installed) {
  const parts = (tag) => tag.slice(1).split(".").map(BigInt);
  const previous = parts(installed);
  for (const [index, part] of parts(target).entries()) {
    if (part !== previous[index]) return part > previous[index];
  }
  return false;
}

function releasePin(current, target) {
  return [current.tag, current.commit, target.tag, target.oid, target.commit, target.sha256, target.manifestHash].join(":");
}

function check(paths, requested, json) {
  try {
    const current = linkedRelease(paths, paths.current);
    if (!current) throw new CliError("no installed release; run pivot install first");
    const target = selectRelease(requested);
    if (current.tag === target.tag) requirePin(current, target);
    if (json) {
      const published = publishedManifest(target);
      return console.log(JSON.stringify({ root: current.dir, tag: target.tag, commit: target.commit, pin: releasePin(current, published) }));
    }
    const available = newerTag(target.tag, current.tag);
    console.log(`installed ${current.tag}; release ${target.tag}: ${available ? "update available" : current.tag === target.tag ? "up to date" : "installed version is newer"}`);
    if (available) process.exitCode = 3;
  } catch (error) {
    throw new CliError(error.message);
  }
}

function installPaths() {
  const { HOME: home, PIVOT_LAUNCH_AGENT_LABEL: label = "ai.pivot.bot" } = process.env;
  if (!home || !isAbsolute(home)) throw new CliError("HOME must be an absolute path");
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(label)) throw new CliError("invalid PIVOT_LAUNCH_AGENT_LABEL");
  const root = process.env.PIVOT_INSTALL_DIR ?? join(realpathSync(home), ".local/share/pivot");
  if (!isAbsolute(root) || resolve(root) === "/") throw new CliError("PIVOT_INSTALL_DIR must be an absolute installation directory");
  return {
    root: resolve(root), home, label,
    releases: join(root, "releases"), current: join(root, "current"), previous: join(root, "previous"), pending: join(root, "pending"),
    target: `gui/${process.getuid()}/${label}`,
    plist: join(home, "Library/LaunchAgents", `${label}.plist`),
    config: join(home, ".pivot/bot/config.json"),
    launcher: join(home, ".local/bin/pivot"),
    state: join(home, ".pivot/bot/state"),
  };
}

function selectRelease(requested) {
  const filter = `.[] | select(.draft == false and .prerelease == false) | select(([.assets[].name] | index("${archive}")) and ([.assets[].name] | index("${manifest}"))) | .tag_name`;
  const published = new Set(mustRun("gh", ["api", `repos/${githubRepo}/releases?per_page=100`, "--paginate", "--jq", filter], { capture: true }).split("\n"));
  const refs = mustRun("git", ["ls-remote", "--quiet", "--tags", "--sort=-version:refname", upstream], { capture: true });
  const byRef = new Map(refs.split("\n").map((line) => {
    const [oid, ref] = line.split("\t");
    return [ref ?? "", oid];
  }));
  for (const [ref, oid] of byRef) {
    const tag = ref.slice("refs/tags/".length);
    if (!ref.startsWith("refs/tags/") || !stableTag.test(tag) || !published.has(tag) || (requested !== undefined && tag !== requested)) continue;
    const commit = byRef.get(`${ref}^{}`) ?? oid;
    if (typeof oid === "string" && gitOid.test(oid) && gitOid.test(commit)) return { tag, oid, commit };
  }
  throw new CliError(requested ? `no published runtime artifact for ${requested}` : "no stable release with a published runtime artifact");
}

function parseManifest(text) {
  const value = JSON.parse(text);
  if (value?.format !== 1 || ![value.tag, value.oid, value.commit, value.sha256].every((field) => typeof field === "string") ||
      !stableTag.test(value.tag) || !gitOid.test(value.oid) || !gitOid.test(value.commit) || !sha256.test(value.sha256)) {
    throw new CliError("invalid release manifest");
  }
  const { format, tag, oid, commit, sha256: checksum } = value;
  return { format, tag, oid, commit, sha256: checksum, recoveryProtocol: value.recoveryProtocol };
}

function readManifest(path) {
  return parseManifest(readRegular(path).toString("utf8"));
}

function publishedManifest(expected) {
  const text = mustRun("gh", ["release", "download", expected.tag, "--repo", githubRepo,
    "--pattern", manifest, "--output", "-"], { capture: true, raw: true });
  const record = parseManifest(text);
  requirePin(record, expected);
  return { ...record, manifestHash: digest(text) };
}

function linkedRelease(paths, link) {
  const stat = lstatSync(link, { throwIfNoEntry: false });
  if (!stat) return undefined;
  if (!stat.isSymbolicLink()) throw new CliError(`${link} must be an installation symlink`);
  const target = readlinkSync(link);
  const tag = target.startsWith("releases/") ? target.slice("releases/".length) : "";
  if (!stableTag.test(tag) || !lstatSync(paths.releases, { throwIfNoEntry: false })?.isDirectory()) {
    throw new CliError(`${link} does not point at a versioned release`);
  }
  const dir = join(paths.releases, tag);
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw new CliError(`${link} has a missing or invalid release directory`);
  const identity = readManifest(join(dir, manifest));
  if (identity.tag !== tag) throw new CliError(`${link} does not match the manifest tag ${identity.tag}`);
  return { dir, ...identity };
}

function requirePin(actual, expected) {
  if (actual.tag !== expected.tag || actual.oid !== expected.oid || actual.commit !== expected.commit) {
    throw new CliError(`release ${expected.tag} no longer matches the selected tag object and commit`);
  }
}

function readRegular(path) {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) throw new CliError(`missing or not a regular file: ${path}`);
  return readFileSync(path);
}

function digest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function verifiedArchive(folder, expected) {
  const metadata = readRegular(join(folder, manifest));
  const identity = parseManifest(metadata.toString("utf8"));
  requirePin(identity, expected);
  const bytes = readRegular(join(folder, archive));
  if (digest(bytes) !== identity.sha256 || (expected.sha256 && expected.sha256 !== identity.sha256)) {
    throw new CliError(`checksum mismatch for ${expected.tag}`);
  }
  if (expected.manifestHash && expected.manifestHash !== digest(metadata)) throw new CliError("release manifest checksum mismatch");
  const tar = gunzipSync(bytes, { maxOutputLength: 64 * 1024 * 1024 });
  const commit = mustRun("git", ["get-tar-commit-id"], { capture: true, input: tar.subarray(0, 1024) });
  if (commit !== expected.commit) throw new CliError(`archive commit does not match ${expected.tag}`);
  return { identity, bytes, tar, metadata };
}

function archiveEntries(tar) {
  const entries = [];
  const seen = new Set();
  let longPath;
  for (let offset = 0; offset + 512 <= tar.length;) {
    if (tar[offset] === 0) return entries;
    const field = (start, length) => tar.subarray(offset + start, offset + start + length).toString("utf8").split("\0")[0];
    const sizeField = field(124, 12).trim();
    const size = Number.parseInt(sizeField, 8);
    const type = field(156, 1);
    if (!/^[0-7]+$/.test(sizeField) || size > tar.length - offset - 512) throw new CliError("invalid release archive entry size");
    const data = tar.subarray(offset + 512, offset + 512 + size);
    const prefix = field(345, 155);
    const path = (longPath ?? (prefix ? `${prefix}/${field(0, 100)}` : field(0, 100))).replace(/\/$/, "");
    const mode = Number.parseInt(field(100, 8), 8);
    offset += 512 + Math.ceil(size / 512) * 512;
    if (type === "g") continue; // git archive's global commit record
    if (type === "x") {
      longPath = /^\d+ path=([^\n]+)\n$/.exec(data.toString("utf8"))?.[1];
      if (!longPath) throw new CliError("unsupported release archive metadata");
      continue;
    }
    longPath = undefined;
    if (!["0", "5"].includes(type) || path.split("/").some((part) => !part || part === "." || part === "..") ||
        seen.has(path) || [manifest, archive, "node_modules"].includes(path.split("/")[0])) {
      throw new CliError(`unsupported release archive entry: ${path}`);
    }
    seen.add(path);
    entries.push({ path, data, directory: type === "5", executable: (mode & 0o111) !== 0 });
  }
  throw new CliError("incomplete release archive");
}

function unpackRelease(scratch, verified) {
  const dir = join(scratch, "runtime");
  mkdirSync(dir);
  for (const entry of archiveEntries(verified.tar)) {
    const destination = join(dir, entry.path);
    if (entry.directory) mkdirSync(destination, { recursive: true });
    else {
      mkdirSync(dirname(destination), { recursive: true });
      writeFileSync(destination, entry.data, { flag: "wx", mode: entry.executable ? 0o755 : 0o644 });
    }
  }
  writeFileSync(join(dir, manifest), verified.metadata, { flag: "wx" });
  writeFileSync(join(dir, archive), verified.bytes, { flag: "wx" });
  // The release carries its own lock and installs from it alone, so the machine needs pnpm, at the major the tree pins:
  // say so here, where the command is missing or too old, instead of failing at the next start.
  const pnpmVersion = execute("pnpm", ["--version"], { capture: true });
  if (pnpmVersion.code !== 0) {
    throw new CliError(`pnpm is required to install a release: install pnpm ${minimumPnpm} and run this again`);
  }
  const pnpmMajor = Number.parseInt(pnpmVersion.output.split(".")[0] ?? "", 10);
  if (!(pnpmMajor >= Number.parseInt(minimumPnpm, 10))) {
    throw new CliError(`pnpm ${minimumPnpm} or newer is required to install a release; this machine has ${pnpmVersion.output}`);
  }
  mustRun("pnpm", ["install", "--prod", "--frozen-lockfile", "--ignore-scripts"], { cwd: dir });
  return dir;
}

function verifyInstalled(release) {
  const { tar } = verifiedArchive(release.dir, release);
  const directories = new Set([""]);
  for (const entry of archiveEntries(tar)) {
    const parent = dirname(entry.path);
    const path = join(release.dir, entry.path);
    if (parent !== "." && !directories.has(parent)) throw new CliError(`archive entry has no verified parent directory: ${entry.path}`);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (entry.directory ? !stat?.isDirectory() : !stat?.isFile()) throw new CliError(`missing or wrong file type: ${entry.path}`);
    if (entry.directory) directories.add(entry.path);
    else if (digest(readFileSync(path)) !== digest(entry.data) || ((stat.mode & 0o111) !== 0) !== entry.executable) {
      throw new CliError(`installed file differs from the archive: ${entry.path}`);
    }
  }
}

function stageRelease(paths, expected, local) {
  const dir = join(paths.releases, expected.tag);
  mkdirSync(paths.releases, { recursive: true, mode: 0o700 });
  if (!lstatSync(paths.releases).isDirectory()) throw new CliError("releases must be a directory, not a symlink");
  if (lstatSync(dir, { throwIfNoEntry: false })) {
    if (!lstatSync(dir).isDirectory()) throw new CliError(`${dir} is not a release directory`);
    const identity = readManifest(join(dir, manifest));
    requirePin(identity, expected);
    if (expected.sha256 && (identity.sha256 !== expected.sha256 || identity.recoveryProtocol !== expected.recoveryProtocol)) throw new CliError("staged release checksum mismatch");
    verifyInstalled({ dir, ...identity });
    return dir;
  }
  const scratch = mkdtempSync(join(paths.releases, ".stage-"));
  try {
    if (!local) mustRun("gh", ["release", "download", expected.tag, "--repo", githubRepo, "--pattern", archive, "--pattern", manifest, "--dir", scratch]);
    renameSync(unpackRelease(scratch, local ?? verifiedArchive(scratch, expected)), dir);
    return dir;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function serviceOf(paths) {
  return execute("launchctl", ["print", paths.target], { capture: true });
}

function withInstallLock(paths, operation) {
  mkdirSync(paths.root, { recursive: true, mode: 0o700 });
  if (!lstatSync(paths.root).isDirectory() || sourceCheckout(paths)) throw new CliError("use a dedicated installation directory, not a Git checkout");
  const lock = join(paths.root, ".install-lock");
  try {
    mkdirSync(lock, { mode: 0o700 });
  } catch (error) {
    if (error.code === "EEXIST") throw new CliError(`an installation transaction holds ${lock}; inspect it before retrying`);
    throw error;
  }
  try {
    return operation();
  } finally {
    rmSync(lock, { recursive: true });
  }
}

function deploy(paths, mode, release, approval) {
  const engine = release.dir;
  const staged = readManifest(join(engine, manifest));
  if (staged.recoveryProtocol !== 1 || !existsSync(join(engine, "packages/host/src/update/recovery.ts"))) throw new CliError("release lacks the recovery protocol, use a manual supervised transition");
  if (mode === "update") console.log(`Activating ${release.tag} will restart the LaunchAgent and supervisor.`);
  const result = execute("bash", [join(engine, "scripts/deploy.sh"), mode, paths.root, release.tag, release.oid, release.commit, release.sha256 ?? staged.sha256], {
    capture: true,
    cwd: release.dir, env: { ...process.env, PIVOT_LAUNCH_AGENT_LABEL: paths.label, PIVOT_DEPLOY_NODE: process.execPath, PIVOT_DEPLOY_APPROVED: release.commit, PIVOT_MIGRATION_APPROVED: approval === release.tag ? release.dir : "" },
  });
  if (result.output) console.log(result.output);
  if (result.code) throw new CliError(result.error || "activation failed", result.code);
  if (result.error) console.error(result.error);
  requirePin(linkedRelease(paths, paths.current), release);
}

function install(paths, { requested, preview: prepare }) {
  if (!prepare && (lstatSync(paths.plist, { throwIfNoEntry: false }) || serviceOf(paths).code === 0)) {
    throw new CliError("a LaunchAgent with this label already exists; use pivot status or pivot update");
  }
  if (linkedRelease(paths, paths.current)) throw new CliError("a release is already installed; use pivot update");
  const staged = linkedRelease(paths, paths.pending);
  if (staged && requested && staged.tag !== requested) throw new CliError(`already prepared ${staged.tag}; finish that install or remove the pending symlink`);
  const expected = selectRelease(requested ?? staged?.tag);
  if (staged) requirePin(staged, expected);
  const dir = stageRelease(paths, expected);
  if (!staged) symlinkSync(`releases/${expected.tag}`, paths.pending);
  if (prepare) return console.log(`prepared: ${expected.tag} (${expected.commit})`);
  if (!existsSync(paths.config)) {
    mkdirSync(dirname(paths.config), { recursive: true, mode: 0o700 });
    throw new CliError(`log in to the model provider with pi, put config.json at ${paths.config}, then rerun pivot install`);
  }
  deploy(paths, "install", { dir, ...expected });
  rmSync(paths.pending);
}

function printVersion(release) {
  console.log(`installed: ${release.tag} (${release.commit})`);
}

function update(paths, { requested, from, preview, approval, pin }, selected = () => {}) {
  const current = linkedRelease(paths, paths.current);
  if (!current) throw new CliError("no installed release; run pivot install first");
  const supplied = from ? readManifest(join(from, manifest)) : undefined;
  const expected = publishedManifest(selectRelease(supplied?.tag ?? requested));
  selected(expected.tag);
  if (pin && (pin !== releasePin(current, expected) || !newerTag(expected.tag, current.tag))) throw new CliError("selected release or active installation changed");
  if (approval && approval !== expected.tag) throw new CliError(`migration approval does not match ${expected.tag}`);
  const local = from ? verifiedArchive(from, expected) : undefined;
  if (preview) {
    printVersion(current);
    if (current.tag !== expected.tag) console.log("Activation will restart the LaunchAgent and supervisor. One-way migrations need separate approval and zero open Tickets. A restore may lose records since backup.");
    console.log(`target: ${expected.tag} (${expected.commit}; tag object ${expected.oid})`);
    return;
  }
  if (current.tag === expected.tag) {
    requirePin(current, expected);
    if (current.sha256 !== expected.sha256) throw new CliError("installed archive checksum mismatch");
    verifyInstalled(current);
    console.log(`already on ${expected.tag}`);
    return printVersion(current);
  }
  linkedRelease(paths, paths.previous);
  verifyInstalled(current);
  const dir = stageRelease(paths, expected, local);
  const after = publishedManifest(selectRelease(expected.tag));
  requirePin(after, expected);
  if (after.manifestHash !== expected.manifestHash) throw new CliError("published manifest changed during download");
  verifyInstalled({ dir, ...expected });
  deploy(paths, "update", { dir, ...expected }, approval);
}

// Only the external lock owner publishes the result. It survives both Host processes.
function runUpdate(paths, options) {
  if (!existsSync(paths.current)) throw new CliError("no installed release; run pivot install first");
  const file = join(paths.state, "release-update.json");
  const temp = join(paths.state, `.release-update-${process.pid}`);
  let tag = options.requested;
  function record(stage, detail) {
    writeFileSync(temp, JSON.stringify({ tag, stage, detail, at: Date.now() }), { flag: "wx", mode: 0o600 });
    renameSync(temp, file);
  }
  record("running");
  try {
    if (options.pin && process.env.PIVOT_UPDATE_ACK === "3") writeFileSync(3, "started");
    update(paths, options, (target) => { tag = target; record("running"); });
    record("complete");
  } catch (error) {
    // Arbitrary command stderr (including configuration diagnostics) stays in the owner's log.
    const detail = error.message.includes("--approve-migration")
      ? "One-way migration requires separate approval, zero open Tickets and a backup. Restoring may lose records since backup."
      : error.message.includes("rollback completed") ? "Activation failed. Rollback completed."
      : error.message.includes("rolling back") ? "Activation failed. Check recovery state before retrying."
      : "Update refused or verification failed. Check the launcher output.";
    record("failed", detail);
    throw error;
  }
}

function rollback(paths, expected) {
  const current = linkedRelease(paths, paths.current);
  const previous = linkedRelease(paths, paths.previous);
  if (!current || !previous) throw new CliError("no previous release to roll back to; a successful update must retain one first");
  if (current.tag === previous.tag) throw new CliError("previous points to the current release; run pivot status --install");
  if (expected && previous.tag !== expected) throw new CliError(`expected previous release ${expected}, found ${previous.tag}`);
  verifyInstalled(current);
  verifyInstalled(previous);
  deploy(paths, "update", previous);
}

function sourceCheckout(paths) {
  return Boolean(lstatSync(join(paths.root, ".git"), { throwIfNoEntry: false }));
}

function installStatus(paths) {
  const repair = "set PIVOT_INSTALL_DIR to the intended release installation, or see Release and deploy for a clean reinstall";
  try {
    if (sourceCheckout(paths)) {
      console.log("install method: source checkout");
      if ([paths.current, paths.previous, paths.pending, paths.releases].some((path) => lstatSync(path, { throwIfNoEntry: false }))) {
        throw new CliError("source checkout also contains release installation entries; keep the two in separate directories");
      }
      return;
    }
    console.log(`install method: ${lstatSync(paths.root, { throwIfNoEntry: false }) ? "release installation" : "not installed"}`);
    if (lstatSync(paths.root, { throwIfNoEntry: false }) && !lstatSync(paths.root).isDirectory()) {
      throw new CliError("installation root must be a directory, not a symlink");
    }
    const current = linkedRelease(paths, paths.current);
    if (!current) throw new CliError("no installed release; run pivot install");
    const previous = linkedRelease(paths, paths.previous);
    if (previous?.tag === current.tag) throw new CliError("previous points to the current release");
    verifyInstalled(current);
    console.log(`current: ${current.tag} (${current.commit}); archive and files verified`);
    if (previous) {
      verifyInstalled(previous);
      console.log(`previous: ${previous.tag} (${previous.commit}); archive and files verified`);
    } else console.log("previous: none");
  } catch (error) {
    throw new CliError(`${error.message}; repair: ${repair}`);
  }
}

function belongsToInstallation(paths, service) {
  return service.output.split("\n").some((line) => line.trimStart() === `working directory = ${paths.current}`);
}

function loadedService(paths) {
  const service = serviceOf(paths);
  if (service.code === 0) return service;
  if (/Could not find service/.test(service.error)) return undefined;
  throw new CliError(`could not determine whether the LaunchAgent is loaded: ${service.error || `launchctl exited with status ${service.code}`}`);
}

function requireOwnedPlist(paths) {
  const plist = lstatSync(paths.plist, { throwIfNoEntry: false });
  if (!plist) return false;
  const extract = (key) => mustRun("plutil", ["-extract", key, "raw", "-o", "-", paths.plist], { capture: true });
  if (!plist.isFile() || extract("WorkingDirectory") !== paths.current ||
      extract("ProgramArguments.1") !== join(paths.current, "packages/host/src/supervisor-cli.ts")) {
    throw new CliError("refusing to remove a LaunchAgent definition that does not belong to this installation");
  }
  return true;
}

function contains(parent, child) {
  const path = relative(parent, child);
  return path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

function requireStoppedHost(paths) {
  const pidFile = join(paths.state, "pivot.pid");
  if (!lstatSync(pidFile, { throwIfNoEntry: false })) return;
  const pid = Number(readRegular(pidFile).toString("utf8").trim());
  if (!Number.isInteger(pid) || pid <= 0 || pid > 0x7fffffff) throw new CliError("cannot verify the Pivot host PID; inspect pivot.pid before retrying");
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (error.code === "ESRCH") return;
    throw error;
  }
  throw new CliError("the Pivot host is still running; stop it before uninstalling");
}

function uninstall(paths, args) {
  if (!args.includes("--yes") || new Set(args).size !== args.length || args.some((arg) => !["--yes", "--stop"].includes(arg))) {
    throw new CliError("usage: pivot uninstall --yes [--stop]; config and state are kept", 2);
  }
  if (!lstatSync(paths.root, { throwIfNoEntry: false })) throw new CliError("no release installation to uninstall");
  const root = realpathSync(paths.root);
  const home = realpathSync(paths.home);
  const dataPaths = [join(home, ".pivot"), dirname(paths.config), paths.config, paths.state];
  const overlaps = (path) => contains(root, path) || contains(path, root);
  if (dataPaths.some((path) => overlaps(path) || (existsSync(path) && overlaps(realpathSync(path))))) {
    throw new CliError("installation and instance data must be in separate directories");
  }
  withInstallLock(paths, () => {
    const links = [paths.current, paths.previous, paths.pending];
    const known = new Set(["current", "previous", "pending", "releases", ".install-lock"]);
    if (readdirSync(root).some((name) => !known.has(name))) throw new CliError("unrecognized entries in installation directory; refusing to remove it");
    if (!lstatSync(paths.releases, { throwIfNoEntry: false })?.isDirectory()) throw new CliError("no release directory to uninstall");
    const releases = readdirSync(paths.releases, { withFileTypes: true });
    if (!releases.length || releases.some((entry) => !entry.isDirectory() || !stableTag.test(entry.name) ||
        readManifest(join(paths.releases, entry.name, manifest)).tag !== entry.name)) {
      throw new CliError("unrecognized entries in releases directory; refusing to remove it");
    }
    for (const link of links) {
      if (lstatSync(link, { throwIfNoEntry: false }) && !lstatSync(link).isSymbolicLink()) throw new CliError(`${link} is not an installation symlink`);
    }
    const service = loadedService(paths);
    if (service && !belongsToInstallation(paths, service)) throw new CliError("loaded LaunchAgent does not belong to this installation");
    if (service && !args.includes("--stop")) throw new CliError("the LaunchAgent is loaded; use pivot uninstall --yes --stop to stop it first");
    const plist = requireOwnedPlist(paths);
    const launcher = lstatSync(paths.launcher, { throwIfNoEntry: false });
    const ownLauncher = launcher && (launcher.isFile() || launcher.isSymbolicLink()) &&
      existsSync(paths.launcher) && realpathSync(paths.launcher) === realpathSync(process.argv[1]);
    if (launcher && !ownLauncher) throw new CliError("the launcher at the installation path is not this launcher; refusing to remove it");
    if (service) {
      mustRun("launchctl", ["bootout", paths.target], { capture: true });
      if (loadedService(paths)) throw new CliError("the LaunchAgent is still loaded; no files were removed");
    }
    requireStoppedHost(paths);
    if (plist) rmSync(paths.plist);
    for (const link of links) rmSync(link, { force: true });
    rmSync(paths.releases, { recursive: true });
    if (ownLauncher) rmSync(paths.launcher);
  });
  rmdirSync(paths.root);
  console.log("uninstalled Pivot; config and state were kept");
}

function printService(paths) {
  const service = serviceOf(paths);
  if (service.code === 127) return;
  if (service.code !== 0) console.log(`LaunchAgent: not loaded (${paths.target})`);
  else if (!belongsToInstallation(paths, service)) {
    console.log(`LaunchAgent: points away from ${paths.current}`);
  } else {
    console.log(`LaunchAgent: ${paths.target}`);
    for (const line of service.output.split("\n")) if (/^\s*(state|pid|last exit code) = /.test(line)) console.log(line.trimStart());
  }
}

async function loadHost(paths, release, name, file, args) {
  const entry = join(release.dir, "packages/host/src", file);
  if (!existsSync(entry)) throw new CliError(`this release does not supply ${file}; choose a newer release`);
  process.chdir(release.dir);
  if (name === "launchd") {
    if (args[0] === "install" && args.includes("--yes")) throw new CliError("use pivot install or bootstrap the installed definition to restart an existing service");
    process.env.PIVOT_LAUNCHD_DIR = paths.current;
  }
  process.argv.splice(1, process.argv.length - 1, entry, ...args);
  await import(pathToFileURL(entry).href);
}

async function main([name, ...args]) {
  if (name === "--help" || name === "-h") return usage(console.log);
  if (!Object.hasOwn(commands, name)) {
    usage(console.error);
    throw new CliError(name ? `unknown command: ${name}` : "choose a command", 2);
  }
  const [syntax, summary, file] = commands[name];
  if (args.length === 1 && ["--help", "-h"].includes(args[0])) {
    console.log(`usage: pivot ${name}${syntax}\n${summary}`);
    return;
  }
  if (!syntax && args.length > 0) throw new CliError(`usage: pivot ${name}`, 2);
  if (name !== "version" && name !== "--version" && Number(process.versions.node.split(".")[0]) < minimumNode) {
    throw new CliError(`Node.js ${minimumNode} or newer is required`);
  }
  if (name === "update" && args.length === 1 && args[0] === "--result") {
    const paths = installPaths();
    return console.log(readRegular(join(paths.state, "release-update.json")).toString("utf8"));
  }
  const options = name === "install" || name === "update" ? releaseArgs(name, args) : undefined;
  if (releaseWrites.has(name) && process.env.PIVOT_AGENT_SESSION !== undefined && !(name === "update" && options.preview)) {
    throw new CliError(`the owner must run pivot ${name} from a terminal, not from a Pivot agent session`);
  }
  const alternate = process.env.PIVOT_HOME ? "PIVOT_HOME" : process.env.PIVOT_CONFIG ? "PIVOT_CONFIG" : undefined;
  if (alternate && (releaseWrites.has(name) || name === "launchd")) {
    throw new CliError(`unset ${alternate}; this command only targets the default instance`, name === "launchd" ? 2 : 1);
  }
  const paths = installPaths();
  if (name === "uninstall") return uninstall(paths, args);
  if (name === "status" && args.length) {
    if (args.length !== 1 || args[0] !== "--install") throw new CliError(`usage: pivot status${syntax}`, 2);
    return installStatus(paths);
  }
  if (name === "check") return args.length === 1 && args[0] === "--json" ? check(paths, undefined, true) : check(paths, optionalTag(name, "--tag", args));
  if (name === "rollback") {
    const expected = optionalTag(name, "--expect", args);
    return withInstallLock(paths, () => rollback(paths, expected));
  }
  if (options) {
    if (name === "update" && options.preview) return update(paths, options);
    return withInstallLock(paths, () => name === "install" ? install(paths, options) : runUpdate(paths, options));
  }
  const release = linkedRelease(paths, paths.current);
  if (name === "version" || name === "--version") {
    if (release) printVersion(release);
    else console.log("installed: none");
    console.log(`runtime minimums: Node.js >=${minimumNode}; pi >=${minimumPi}; pnpm ${minimumPnpm}`);
    return;
  }
  if (!release) throw new CliError("no installed release; run pivot install first");
  if (name === "status") printVersion(release);
  if (name === "status" && !alternate) printService(paths);
  if (name === "start" && !alternate && serviceOf(paths).code === 0) {
    throw new CliError("the default instance is managed by launchd; use a separate PIVOT_HOME for a foreground instance");
  }
  if (file) await loadHost(paths, release, name, file, args);
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(`pivot: ${error instanceof Error ? error.message : "unexpected failure"}`);
  process.exitCode = error instanceof CliError ? error.code : 1;
}
