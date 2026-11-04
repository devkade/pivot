import { dirname } from "node:path";

export interface LaunchctlResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface LaunchdDeps {
  readonly label: string;
  readonly plistPath: string;
  readonly logDir: string;
  readonly authPath: string;
  readonly uid: number;
  readonly vars: Readonly<Record<string, string>>;
  readonly readTemplate: () => Promise<string>;
  readonly writeFile: (path: string, content: string) => Promise<void>;
  readonly removeFile: (path: string) => Promise<void>;
  readonly makeDir: (path: string, mode: number) => Promise<void>;
  readonly authMode: (path: string) => Promise<number | undefined>;
  readonly launchctl: (args: readonly string[]) => Promise<LaunchctlResult>;
  readonly log: (line: string) => void;
  readonly error: (line: string) => void;
}

const xml = (value: string): string => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function launchdVars(env: Readonly<Record<string, string | undefined>>, node: string, repo: string): Record<string, string> {
  if (!env.HOME) throw new Error("HOME is not set; the LaunchAgent needs it");
  return { NODE: node, NODE_DIR: dirname(node), REPO: repo, HOME: env.HOME, PATH: env.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin" };
}

export function renderPlist(template: string, vars: Readonly<Record<string, string>>): string {
  return template.replace(/@([A-Z_]+)@/g, (token, name: string) => {
    const value = vars[name];
    if (value === undefined) throw new Error(`plist template token ${token} has no value`);
    return xml(value);
  });
}

function field(text: string, key: string): string {
  const match = new RegExp(`^\\s*${key} = (.+)$`, "m").exec(text);
  return match?.[1]?.trim() ?? "unknown";
}

const USAGE = "usage: launchd-cli [print | install --yes | uninstall --yes | status]";

function launchctlFailed(step: string, result: LaunchctlResult, deps: LaunchdDeps): number {
  deps.error(`launchctl ${step} failed with exit ${result.code}: ${result.stderr.trim()}`);
  return 1;
}

export async function runLaunchdCommand(argv: readonly string[], deps: LaunchdDeps): Promise<number> {
  const [command = "print", ...rest] = argv;
  if (rest.some((arg) => arg !== "--yes")) {
    deps.error(USAGE);
    return 2;
  }
  const yes = rest.includes("--yes");
  const domain = `gui/${deps.uid}`;
  const target = `${domain}/${deps.label}`;
  switch (command) {
    case "print": {
      deps.log(`target: ${deps.plistPath}`);
      deps.log(renderPlist(await deps.readTemplate(), deps.vars));
      return 0;
    }
    case "install": {
      const mode = await deps.authMode(deps.authPath);
      if (mode === undefined) {
        deps.error(`${deps.authPath} is missing; run setup first: npm run setup -w @pivot/host -- <entryId>`);
        return 1;
      }
      if (mode !== 0o600) {
        deps.error(`${deps.authPath} has mode ${mode.toString(8).padStart(4, "0")}; it must be 0600`);
        return 1;
      }
      const plist = renderPlist(await deps.readTemplate(), deps.vars);
      if (!yes) {
        deps.log(`would create ${deps.logDir} (mode 0700)`);
        deps.log(`would write ${deps.plistPath}`);
        deps.log(`would run: launchctl bootstrap ${domain} ${deps.plistPath}`);
        deps.log(`would run: launchctl kickstart -k ${target}`);
        deps.log("re-run with --yes to apply");
        return 2;
      }
      await deps.makeDir(deps.logDir, 0o700);
      await deps.writeFile(deps.plistPath, plist);
      const bootstrap = await deps.launchctl(["bootstrap", domain, deps.plistPath]);
      if (bootstrap.code !== 0) return launchctlFailed("bootstrap", bootstrap, deps);
      const kickstart = await deps.launchctl(["kickstart", "-k", target]);
      if (kickstart.code !== 0) return launchctlFailed("kickstart", kickstart, deps);
      deps.log(`installed ${target}`);
      return 0;
    }
    case "uninstall": {
      if (!yes) {
        deps.log(`would run: launchctl bootout ${target}`);
        deps.log(`would remove ${deps.plistPath}; state under ~/.pivot/ is left alone`);
        deps.log("re-run with --yes to apply");
        return 2;
      }
      const bootout = await deps.launchctl(["bootout", target]);
      if (bootout.code !== 0) return launchctlFailed("bootout", bootout, deps);
      await deps.removeFile(deps.plistPath);
      deps.log(`uninstalled ${target}`);
      return 0;
    }
    case "status": {
      const result = await deps.launchctl(["print", target]);
      if (result.code !== 0) {
        deps.log(`${target} is not loaded`);
        return 1;
      }
      deps.log(
        `${target}: state ${field(result.stdout, "state")}, pid ${field(result.stdout, "pid")}, last exit code ${field(result.stdout, "last exit code")}`,
      );
      return 0;
    }
    default:
      deps.error(USAGE);
      return 2;
  }
}
