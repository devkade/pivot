// Which launchd label and log directory a console instance gets, and the PIVOT_HOME block its plist needs. Pure
// (no fs, no env): launchd-cli.ts is the only caller that reads real files and process.env.
import { join } from "node:path";
import { stateDirOf, type PivotPaths } from "@pivot/host";

const LABEL = "ai.pivot.console";
// A launchd label's final segment; keeps the instance name out of shell-unsafe or XML-unsafe territory too.
const INSTANCE_RE = /^[a-z0-9.-]+$/;

export class ConsoleLaunchdError extends Error {}

export interface ConsoleLaunchdIdentity {
  readonly label: string;
  readonly logDir: string;
  // Present, and non-default, only when this home differs from the default (~/.pivot): the plist's
  // EnvironmentVariables must carry PIVOT_HOME so the console process launchd starts resolves the same home.
  readonly pivotHome?: string;
}

// The default home keeps the one fixed label `scripts/deploy.sh` restarts; any other home is named after its own
// config.json's `instance`, so two homes never collide on ~/Library/LaunchAgents or state/logs.
export async function consoleLaunchdIdentityOf(paths: PivotPaths, defaultHome: boolean, readConfig: (path: string) => Promise<string>): Promise<ConsoleLaunchdIdentity> {
  const logDir = join(stateDirOf(paths.botDir), "logs");
  if (defaultHome) return { label: LABEL, logDir };
  const configPath = join(paths.botDir, "config.json");
  const instance = await instanceOf(configPath, readConfig);
  if (instance === undefined) {
    throw new ConsoleLaunchdError(`no settings file at ${configPath}; the console needs an instance name there before it can run under launchd for PIVOT_HOME=${paths.homeDir}`);
  }
  if (!INSTANCE_RE.test(instance)) {
    throw new ConsoleLaunchdError(`instance "${instance}" at ${configPath} must match ${INSTANCE_RE} to become a launchd label`);
  }
  return { label: `${LABEL}.${instance}`, logDir, pivotHome: paths.homeDir };
}

// Reads only the one field this needs, so a malformed or not-yet-written settings file (same "missing" case a
// console main.ts dev with no settings tolerates) reports as "no instance" rather than failing the parse.
async function instanceOf(configPath: string, readConfig: (path: string) => Promise<string>): Promise<string | undefined> {
  let text: string;
  try {
    text = await readConfig(configPath);
  } catch {
    return undefined;
  }
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    return undefined;
  }
  const instance = typeof root === "object" && root !== null ? (root as Record<string, unknown>).instance : undefined;
  return typeof instance === "string" && instance.length > 0 ? instance : undefined;
}

const XML_ESCAPE: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };

// The plist template's `@PIVOT_HOME_BLOCK@` marker, substituted before the usual `@TOKEN@` rendering (which
// escapes a value in place, not a whole XML fragment): empty for the default home, so its plist stays byte for
// byte what it was before this changed, or one PIVOT_HOME entry for any other home.
export function withPivotHomeBlock(template: string, pivotHome: string | undefined): string {
  const block = pivotHome === undefined ? "" : `    <key>PIVOT_HOME</key>\n    <string>${pivotHome.replace(/[&<>]/g, (ch) => XML_ESCAPE[ch]!)}</string>\n`;
  return template.replace("@PIVOT_HOME_BLOCK@\n", block);
}
