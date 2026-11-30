#!/usr/bin/env node
// Standalone: this file still runs when the installed release predates it.
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";

const commands = {
  install: ["", "Install a stable release and the default LaunchAgent"],
  update: [" [vX.Y.Z] [--dry-run]", "Deploy a stable release or preview the target"],
  status: ["", "Show the checkout, service state and offline status snapshot", "status-cli.ts"],
  "--version": ["", "Show the checkout tag and commit"],
  start: ["", "Run the supervisor in the foreground", "supervisor-cli.ts"],
  setup: [" <entryId> [--package <name>] [--instance <name>] [--<option> <value>...]", "Configure an extension", "setup-cli.ts"],
  "check-config": ["", "Validate settings and models offline", "check-config-cli.ts"],
  launchd: [" [print|status|install --yes|uninstall --yes]", "Manage the default macOS LaunchAgent", "launchd-cli.ts"],
  migrate: [" [--settings-only]", "Migrate the instance layout or only its settings", "migrate-cli.ts"],
  prompts: ["", "Show the composed prompts", "prompts-cli.ts"],
  instructions: ["", "Alias for prompts", "prompts-cli.ts"],
};
const stableTag = /^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const upstream = "https://github.com/devkade/pivot.git";
const origins = /^(https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)devkade\/pivot(\.git)?$/;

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

function execute(command, args, capture = false) {
  const result = spawnSync(command, args, { encoding: "utf8", stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit" });
  if (result.error && result.error.code !== "ENOENT") throw new CliError(`${command}: ${result.error.code ?? "could not start"}`);
  return { code: result.status ?? (result.error ? 127 : 1), output: result.stdout?.trimEnd() ?? "", error: result.stderr?.trimEnd() ?? "" };
}

function mustRun(command, args, capture = false) {
  const result = execute(command, args, capture);
  if (result.code !== 0) throw new CliError(result.error || `${command} exited with status ${result.code}`, result.code);
  return result.output;
}

function parseUpdate(args) {
  let requested;
  let dryRun = false;
  for (const arg of args) {
    if (arg === "--dry-run" && !dryRun) dryRun = true;
    else if (stableTag.test(arg) && requested === undefined) requested = arg;
    else throw new CliError("usage: pivot update [vX.Y.Z] [--dry-run]", 2);
  }
  return { requested, dryRun };
}

function prodPaths() {
  const { HOME: home } = process.env;
  if (!home || !isAbsolute(home)) throw new CliError("HOME must be an absolute path");
  const repo = join(realpathSync(home), "pivot-prod");
  const bot = join(home, ".pivot/bot");
  const uid = process.getuid?.();
  return {
    repo,
    target: `gui/${uid}/ai.pivot.bot`,
    plist: join(home, "Library/LaunchAgents/ai.pivot.bot.plist"),
    config: join(bot, "config.json"),
    log: join(bot, "state/logs/pivot.out.log"),
  };
}

function present(path) {
  return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
}

function enterCheckout(repo) {
  if (lstatSync(repo, { throwIfNoEntry: false })?.isDirectory() !== true || !statSync(join(repo, ".git"), { throwIfNoEntry: false })?.isDirectory()) {
    throw new CliError(`expected a standalone Pivot clone at ${repo}`);
  }
  process.chdir(repo);
  const origin = execute("git", ["config", "--get", "remote.origin.url"], true);
  if (origin.code !== 0 || !origins.test(origin.output)) throw new CliError("the checkout origin is not devkade/pivot");
}

function requireClean() {
  if (mustRun("git", ["status", "--porcelain"], true)) throw new CliError("the prod checkout has local changes");
}

function selectRelease(remote, requested) {
  const refs = execute("git", ["ls-remote", "--quiet", "--tags", "--refs", "--sort=-version:refname", remote], true);
  if (refs.code !== 0) throw new CliError("could not read remote release tags (check Git access)");
  for (const line of refs.output.split("\n")) {
    const [oid, ref] = line.split("\t");
    const tag = ref?.slice("refs/tags/".length);
    if (tag && stableTag.test(tag) && (requested === undefined || requested === tag)) return { tag, oid };
  }
  throw new CliError(requested ? `no remote release tag ${requested}` : "no stable release tags found");
}

function checkoutTag() {
  return mustRun("git", ["tag", "--points-at", "HEAD", "--sort=-version:refname"], true).split("\n").find((tag) => stableTag.test(tag));
}

function printVersion() {
  const sha = mustRun("git", ["rev-parse", "--short", "HEAD"], true);
  console.log(`checkout: ${checkoutTag() ?? "untagged"} (${sha})`);
}

function serviceOf(target) {
  return execute("launchctl", ["print", target], true);
}

function usesCheckout(service, repo) {
  return service.split("\n").some((line) => line.trimStart() === `working directory = ${repo}`);
}

async function loadHost(repo, file, args = []) {
  const entry = join(repo, "packages/host/src", file);
  if (!existsSync(entry)) throw new CliError(`this release does not supply ${file}; choose a newer release`);
  // These executable modules also back the npm scripts. Give them the same argv and cwd.
  process.argv.splice(1, process.argv.length - 1, entry, ...args);
  await import(pathToFileURL(entry).href);
}

function cloneRelease(repo) {
  const { tag, oid } = selectRelease(upstream);
  mustRun("git", ["clone", "--branch", tag, "--", upstream, repo]);
  const cloned = mustRun("git", ["-C", repo, "rev-parse", "--verify", `refs/tags/${tag}`], true);
  if (cloned !== oid) throw new CliError(`release tag ${tag} changed while cloning`);
  mustRun("git", ["-C", repo, "checkout", "--quiet", "--detach", `refs/tags/${tag}`]);
}

async function install(paths) {
  const service = serviceOf(paths.target);
  if (service.code === 127) throw new CliError("launchctl is required; run this on macOS as the logged-in user");
  if (present(paths.plist) || service.code === 0) throw new CliError("a Pivot LaunchAgent already exists; run pivot status");
  if (!present(paths.repo)) cloneRelease(paths.repo);
  enterCheckout(paths.repo);
  requireClean();
  if (!checkoutTag()) throw new CliError("the checkout must be pinned to a stable release tag");
  mustRun("npm", ["ci", "--ignore-scripts"]);
  if (!statSync(paths.config, { throwIfNoEntry: false })?.isFile()) {
    mkdirSync(dirname(paths.config), { recursive: true, mode: 0o700 });
    throw new CliError(`log in to the model provider with pi, put config.json at ${paths.config}, then rerun pivot install`);
  }
  await loadHost(paths.repo, commands["check-config"][2]);
  if (process.exitCode) {
    console.error("pivot: fix the configuration or model login reported above, then rerun pivot install");
    return;
  }
  await launchd(paths, ["install", "--yes"]);
  if (process.exitCode) return;
  printVersion();
  console.log(`LaunchAgent installed; watch for pivot: open in ${paths.log}`);
}

async function launchd(paths, args) {
  if (args[0] === "install" && args.slice(1).every((arg) => arg === "--yes") && args.includes("--yes")) {
    if (present(paths.plist) || serviceOf(paths.target).code === 0) throw new CliError("a Pivot LaunchAgent already exists; run pivot status");
    // Existing release tags assume the per-user LaunchAgents directory exists.
    mkdirSync(dirname(paths.plist), { recursive: true, mode: 0o700 });
  }
  await loadHost(paths.repo, commands.launchd[2], args);
}

function requireDeployService(paths) {
  if (!statSync(paths.plist, { throwIfNoEntry: false })?.isFile()) throw new CliError("the Pivot LaunchAgent plist is missing; run pivot install first");
  const service = serviceOf(paths.target);
  if (service.code !== 0) throw new CliError("the Pivot LaunchAgent is not loaded; load it before updating");
  if (!usesCheckout(service.output, paths.repo)) throw new CliError(`the loaded Pivot LaunchAgent does not point at ${paths.repo}`);
  // Rollback bootstraps the plist from disk, so check it as well as the loaded definition.
  const directory = mustRun("plutil", ["-extract", "WorkingDirectory", "raw", "-o", "-", paths.plist], true);
  if (directory !== paths.repo) throw new CliError(`the Pivot LaunchAgent plist does not point at ${paths.repo}`);
}

function update(paths, { requested, dryRun }) {
  if (!dryRun) {
    requireClean();
    requireDeployService(paths);
  }
  const { oid, tag } = selectRelease("origin", requested);
  const local = execute("git", ["rev-parse", "--verify", "--quiet", `refs/tags/${tag}`], true);
  if (local.code === 0 && local.output !== oid) throw new CliError(`local tag ${tag} differs from origin; refusing to deploy a moved tag`);
  if (dryRun) {
    printVersion();
    console.log(`target: ${tag}`);
    return;
  }
  if (local.code === 0 && mustRun("git", ["rev-parse", `refs/tags/${tag}^{commit}`], true) === mustRun("git", ["rev-parse", "HEAD"], true)) {
    console.log(`already on ${tag}`);
    printVersion();
    return;
  }
  process.exitCode = execute("bash", ["scripts/deploy.sh", tag]).code;
}

function printService(paths) {
  const service = serviceOf(paths.target);
  if (service.code === 127) return;
  if (service.code !== 0) console.log(`LaunchAgent: not loaded (${paths.target})`);
  else if (!usesCheckout(service.output, paths.repo)) console.log(`LaunchAgent: points away from ${paths.repo}`);
  else {
    console.log(`LaunchAgent: ${paths.target}`);
    for (const line of service.output.split("\n")) if (/^\s*(state|pid|last exit code) = /.test(line)) console.log(line.trimStart());
  }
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
  const preview = name === "update" ? parseUpdate(args) : undefined;
  if (!syntax && args.length > 0) throw new CliError(`usage: pivot ${name}`, 2);
  if (Number(process.versions.node.split(".")[0]) < 24) throw new CliError("Node.js 24 or newer is required");
  const alternateHome = Boolean(process.env.PIVOT_HOME);
  const alternateConfig = Boolean(process.env.PIVOT_CONFIG);
  if (["install", "update", "launchd"].includes(name) && (alternateHome || alternateConfig)) {
    const override = alternateHome ? "PIVOT_HOME" : "PIVOT_CONFIG";
    throw new CliError(`unset ${override}; this command only targets the default instance`, name === "launchd" ? 2 : 1);
  }
  const paths = prodPaths();
  if (name === "install") return install(paths);
  enterCheckout(paths.repo);
  if (preview) return update(paths, preview);
  if (name === "launchd") return launchd(paths, args);
  if (name === "--version" || name === "status") printVersion();
  if (name === "status" && !alternateHome && !alternateConfig) printService(paths);
  if (name === "start" && !alternateHome && serviceOf(paths.target).code === 0) {
    throw new CliError("the default instance is managed by launchd; use a separate PIVOT_HOME for a foreground instance");
  }
  if (file) await loadHost(paths.repo, file, args);
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(`pivot: ${error instanceof Error ? error.message : "unexpected failure"}`);
  process.exitCode = error instanceof CliError ? error.code : 1;
}
