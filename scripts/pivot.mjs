#!/usr/bin/env node
// Standalone launcher: download this file from a verified commit, outside the installation.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";

const commands = {
  install: [" [vX.Y.Z] [--prepare]", "Prepare or install a stable release and its LaunchAgent"],
  update: [" [vX.Y.Z] [--dry-run]", "Deploy a stable release or preview the target"],
  status: ["", "Show the installed release, service state and offline status snapshot", "status-cli.ts"],
  "--version": ["", "Show the installed release tag and commit"],
  start: ["", "Run the supervisor in the foreground", "supervisor-cli.ts"],
  setup: [" <entryId> [--package <name>] [--instance <name>] [--<option> <value>...]", "Configure an extension", "setup-cli.ts"],
  "check-config": ["", "Validate settings and models offline", "check-config-cli.ts"],
  launchd: [" [print|status|uninstall --yes]", "Manage the macOS LaunchAgent", "launchd-cli.ts"],
  migrate: [" [--settings-only]", "Migrate the instance layout or only its settings", "migrate-cli.ts"],
  prompts: ["", "Show the composed prompts", "prompts-cli.ts"],
  instructions: ["", "Alias for prompts", "prompts-cli.ts"],
};
const stableTag = /^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const gitOid = /^[0-9a-f]{40}$/;
const sha256 = /^[0-9a-f]{64}$/;
const upstream = "https://github.com/devkade/pivot.git";
const githubRepo = "devkade/pivot";
const archive = "pivot-runtime.tar.gz";
const manifest = "pivot-release.json";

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

function execute(command, args, { capture = false, cwd, env = process.env, input } = {}) {
  const result = spawnSync(command, args, {
    cwd, env, input, encoding: "utf8", maxBuffer: 16 * 1024 * 1024,
    stdio: capture ? [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] : "inherit",
  });
  if (result.error && result.error.code !== "ENOENT") throw new CliError(`${command}: ${result.error.code ?? "could not start"}`);
  return { code: result.status ?? (result.error ? 127 : 1), output: result.stdout?.trimEnd() ?? "", error: result.stderr?.trimEnd() ?? "" };
}

function mustRun(command, args, options) {
  const result = execute(command, args, options);
  if (result.code !== 0) throw new CliError(result.error || `${command} exited with status ${result.code}`, result.code);
  return result.output;
}

function releaseArgs(name, args) {
  const flag = name === "update" ? "--dry-run" : "--prepare";
  let requested;
  let preview = false;
  for (const arg of args) {
    if (arg === flag && !preview) preview = true;
    else if (stableTag.test(arg) && requested === undefined) requested = arg;
    else throw new CliError(`usage: pivot ${name}${commands[name][0]}`, 2);
  }
  return { requested, preview };
}

function installPaths() {
  const { HOME: home, PIVOT_LAUNCH_AGENT_LABEL: label = "ai.pivot.bot" } = process.env;
  if (!home || !isAbsolute(home)) throw new CliError("HOME must be an absolute path");
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(label)) throw new CliError("invalid PIVOT_LAUNCH_AGENT_LABEL");
  const root = process.env.PIVOT_INSTALL_DIR ?? join(realpathSync(home), ".local/share/pivot");
  if (!isAbsolute(root) || resolve(root) === "/") throw new CliError("PIVOT_INSTALL_DIR must be an absolute installation directory");
  return {
    root: resolve(root), home, label,
    releases: join(root, "releases"), current: join(root, "current"), pending: join(root, "pending"),
    target: `gui/${process.getuid()}/${label}`,
    plist: join(home, "Library/LaunchAgents", `${label}.plist`),
    config: join(home, ".pivot/bot/config.json"),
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

function readManifest(path) {
  const value = JSON.parse(readFileSync(path, "utf8"));
  if (value?.format !== 1 || ![value.tag, value.oid, value.commit, value.sha256].every((field) => typeof field === "string") ||
      !stableTag.test(value.tag) || !gitOid.test(value.oid) || !gitOid.test(value.commit) || !sha256.test(value.sha256)) {
    throw new CliError("invalid release manifest");
  }
  const { format, tag, oid, commit, sha256: checksum } = value;
  return { format, tag, oid, commit, sha256: checksum };
}

function linkedRelease(paths, link) {
  const stat = lstatSync(link, { throwIfNoEntry: false });
  if (!stat) return undefined;
  if (!stat.isSymbolicLink()) throw new CliError(`${link} must be an installation symlink`);
  const dir = realpathSync(link);
  const identity = readManifest(join(dir, manifest));
  if (readlinkSync(link) !== `releases/${identity.tag}` || dir !== join(realpathSync(paths.releases), identity.tag)) {
    throw new CliError(`${link} does not point at a versioned release`);
  }
  return { dir, ...identity };
}

function requirePin(actual, expected) {
  if (actual.tag !== expected.tag || actual.oid !== expected.oid || actual.commit !== expected.commit) {
    throw new CliError(`release ${expected.tag} no longer matches the selected tag object and commit`);
  }
}

function downloadRelease(expected, scratch) {
  mustRun("gh", ["release", "download", expected.tag, "--repo", githubRepo, "--pattern", archive, "--pattern", manifest, "--dir", scratch]);
  const identity = readManifest(join(scratch, manifest));
  requirePin(identity, expected);
  const file = join(scratch, archive);
  const bytes = readFileSync(file);
  if (createHash("sha256").update(bytes).digest("hex") !== identity.sha256) throw new CliError(`checksum mismatch for ${expected.tag}`);
  // git archive embeds the actual commit, independently of the manifest. Bound expansion before invoking tar.
  const header = gunzipSync(bytes, { maxOutputLength: 64 * 1024 * 1024 }).subarray(0, 1024);
  const commit = mustRun("git", ["get-tar-commit-id"], { capture: true, input: header });
  if (commit !== expected.commit) throw new CliError(`archive commit does not match ${expected.tag}`);
  const dir = join(scratch, "runtime");
  mkdirSync(dir);
  mustRun("tar", ["-xzf", file, "-C", dir]);
  writeFileSync(join(dir, manifest), JSON.stringify(identity), { flag: "wx" });
  mustRun("npm", ["ci", "--omit=dev", "--ignore-scripts"], { cwd: dir });
  return dir;
}

function stageRelease(paths, expected) {
  const dir = join(paths.releases, expected.tag);
  if (lstatSync(dir, { throwIfNoEntry: false })) {
    if (!lstatSync(dir).isDirectory()) throw new CliError(`${dir} is not a release directory`);
    requirePin(readManifest(join(dir, manifest)), expected);
    return dir;
  }
  const scratch = mkdtempSync(join(paths.releases, ".stage-"));
  try {
    renameSync(downloadRelease(expected, scratch), dir);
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
  if (!lstatSync(paths.root).isDirectory() || existsSync(join(paths.root, ".git"))) throw new CliError("use a dedicated installation directory, not a Git checkout");
  const lock = join(paths.root, ".install-lock");
  try {
    mkdirSync(lock, { mode: 0o700 });
  } catch (error) {
    if (error.code === "EEXIST") throw new CliError(`an installation transaction holds ${lock}; inspect it before retrying`);
    throw error;
  }
  try {
    mkdirSync(paths.releases, { recursive: true, mode: 0o700 });
    if (!lstatSync(paths.releases).isDirectory()) throw new CliError("releases must be a directory, not a symlink");
    return operation();
  } finally {
    rmSync(lock, { recursive: true });
  }
}

function deploy(paths, mode, release) {
  process.exitCode = execute("bash", [join(release.dir, "scripts/deploy.sh"), mode, paths.root, release.tag, release.oid, release.commit], {
    cwd: release.dir, env: { ...process.env, PIVOT_LAUNCH_AGENT_LABEL: paths.label, PIVOT_DEPLOY_NODE: process.execPath },
  }).code;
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
  if (!process.exitCode) rmSync(paths.pending);
}

function printVersion(release) {
  console.log(`installed: ${release.tag} (${release.commit})`);
}

function update(paths, { requested, preview }) {
  const current = linkedRelease(paths, paths.current);
  if (!current) throw new CliError("no installed release; run pivot install first");
  const expected = selectRelease(requested);
  if (preview) {
    printVersion(current);
    console.log(`target: ${expected.tag} (${expected.commit}; tag object ${expected.oid})`);
    return;
  }
  if (current.tag === expected.tag) {
    requirePin(current, expected);
    console.log(`already on ${expected.tag}`);
    return printVersion(current);
  }
  const dir = stageRelease(paths, expected);
  deploy(paths, "update", { dir, ...expected });
}

function printService(paths) {
  const service = serviceOf(paths);
  if (service.code === 127) return;
  if (service.code !== 0) console.log(`LaunchAgent: not loaded (${paths.target})`);
  else if (!service.output.split("\n").some((line) => line.trimStart() === `working directory = ${paths.current}`)) {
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
  if (Number(process.versions.node.split(".")[0]) < 24) throw new CliError("Node.js 24 or newer is required");
  const alternate = process.env.PIVOT_HOME ? "PIVOT_HOME" : process.env.PIVOT_CONFIG ? "PIVOT_CONFIG" : undefined;
  if (alternate && ["install", "update", "launchd"].includes(name)) {
    throw new CliError(`unset ${alternate}; this command only targets the default instance`, name === "launchd" ? 2 : 1);
  }
  const paths = installPaths();
  if (name === "install" || name === "update") {
    const options = releaseArgs(name, args);
    if (name === "update" && options.preview) return update(paths, options);
    return withInstallLock(paths, () => name === "install" ? install(paths, options) : update(paths, options));
  }
  const release = linkedRelease(paths, paths.current);
  if (!release) throw new CliError("no installed release; run pivot install first");
  if (name === "--version" || name === "status") printVersion(release);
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
