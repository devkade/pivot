// Publishes the one host server on the operator's tailnet via Tailscale Serve, and names the authority the resulting
// remote requests must carry (`server/admit.ts`'s tailnet Door). Off by default; `startTailnet` runs one attempt when
// the supervisor's proxy has bound the public port, never polls or retries. Mirrors Ultimate's extensions/tailscale
// (server.ts) and the deleted console's tailnet.ts: HTTPS on the tailnet only, never Funnel, and a mapping this
// process did not create is never replaced or removed.
//
// The supervisor owns this (supervisor-cli.ts): since the proxy holds the public port for the supervisor's whole
// life, the mapping outlives every generation. So this file imports only node:* (check-deps B12), the way the rest of
// the supervisor's files do.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

/** The public port when the tailnet is on and `server.port` is absent, so the tailnet URL survives a restart. */
export const DEFAULT_TAILNET_PORT = 4780;

/** How the supervisor hands the authority to a generation (main.ts), beside PIVOT_PUBLIC_PORT. */
export const TAILNET_ENV = "PIVOT_TAILNET";

/** `server.tailscale`, off unless it says otherwise. */
export interface TailnetSettings {
  readonly enabled: boolean;
  readonly allow?: readonly string[];
}

// Read off whatever the settings file holds under `server`: the supervisor reads that file as plain JSON (check-deps
// B12) and config.ts validates it for everyone else, so both ask these two functions rather than spelling the rule twice.
export function tailnetSettingsOf(server: unknown): TailnetSettings {
  const raw = ((server as { tailscale?: unknown } | undefined)?.tailscale ?? {}) as { enabled?: unknown; allow?: unknown };
  const allow = Array.isArray(raw.allow) ? raw.allow.filter((login): login is string => typeof login === "string") : undefined;
  return { enabled: raw.enabled === true, ...(allow === undefined ? {} : { allow }) };
}

/** The public port `server` asks for: its own, or the fixed default with the tailnet on, so the URL survives a restart. */
export function publicPortOf(server: unknown): number | undefined {
  const port = (server as { port?: unknown } | undefined)?.port;
  if (typeof port === "number") return port;
  return tailnetSettingsOf(server).enabled ? DEFAULT_TAILNET_PORT : undefined;
}

export type TailnetStatus =
  | { readonly state: "off" }
  | { readonly state: "ready"; readonly url: string; readonly allow: readonly string[] }
  | {
      readonly state: "not-installed" | "not-running" | "https-disabled" | "port-conflict" | "error";
      readonly hint: string;
    };

/** What a remote request must carry: the Host it was sent to, and the Tailscale logins that may use it. */
export interface TailnetAuthority {
  readonly dns: string;
  readonly port: number;
  readonly allow: readonly string[];
}

export interface TailnetOptions {
  readonly enabled: boolean;
  // Overrides the default allowlist (the machine owner's Tailscale login).
  readonly allow?: readonly string[];
  // The public port, already bound by the supervisor's proxy: Serve maps https://<dns>:<port> onto it.
  readonly port: number;
  readonly log?: (line: string) => void;
}

export interface TailnetHandle {
  readonly status: TailnetStatus;
  readonly authority: TailnetAuthority | undefined;
  close(): Promise<void>;
}

interface StatusJson {
  readonly BackendState?: string;
  readonly Self?: { readonly DNSName?: string; readonly UserID?: string };
  readonly User?: Record<string, { readonly LoginName?: string }>;
  readonly CertDomains?: readonly string[];
}

interface ServeJson {
  readonly TCP?: Record<string, unknown>;
  readonly Web?: Record<string, { readonly Handlers?: Record<string, { readonly Proxy?: string }> }>;
  readonly AllowFunnel?: Record<string, boolean>;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function ownerLoginOf(node: StatusJson): readonly string[] | undefined {
  const id = node.Self?.UserID;
  const login = id ? node.User?.[id]?.LoginName : undefined;
  return login ? [login] : undefined;
}

// The current Serve mapping of `${dns}:${port}`: the single proxy target it points at, or `foreign` when the port
// is occupied by anything we cannot safely adopt or replace (Funnel, a raw TCP mapping, another authority sharing the
// port, or more than one handler). Serve writes `TCP[port] = {HTTPS: true}` beside every HTTPS Web mapping, so a TCP
// entry is foreign only when no Web mapping of this authority explains it.
function mappingOf(serve: ServeJson, dns: string, port: number): { readonly proxy: string | undefined; readonly foreign: boolean } {
  const authority = `${dns}:${port}`;
  if (
    serve.AllowFunnel?.[authority] === true ||
    (serve.TCP?.[String(port)] !== undefined && serve.Web?.[authority] === undefined) ||
    Object.keys(serve.Web ?? {}).some((key) => key !== authority && Number(key.split(":").at(-1)) === port)
  )
    return { proxy: undefined, foreign: true };
  const handlers = serve.Web?.[authority]?.Handlers;
  if (!handlers) return { proxy: undefined, foreign: false };
  const keys = Object.keys(handlers);
  const proxy = keys.length === 1 ? handlers["/"]?.Proxy : undefined;
  return proxy === undefined ? { proxy: undefined, foreign: true } : { proxy, foreign: false };
}

function operatorHint(error: unknown): string | undefined {
  const stderr = String((error as { readonly stderr?: string } | undefined)?.stderr ?? error);
  return /permission|access denied|not permitted|operator/i.test(stderr) ? "Grant operator rights: sudo tailscale set --operator=$USER" : undefined;
}

export async function startTailnet(options: TailnetOptions): Promise<TailnetHandle> {
  const log = options.log ?? ((): void => undefined);
  const off: TailnetHandle = { status: { state: "off" }, authority: undefined, close: async () => undefined };
  if (!options.enabled) return off;

  const cli = process.env.TAILSCALE_COMMAND ?? "tailscale";
  const port = options.port;
  const localTarget = `http://127.0.0.1:${port}`;
  const command = (args: readonly string[]) => run(cli, args, { timeout: 15_000, maxBuffer: 1024 * 1024 });

  const fail = (state: Exclude<TailnetStatus["state"], "off" | "ready">, hint: string): TailnetHandle => {
    log(`pivot-supervisor: tailscale ${state} - ${hint}; serving on loopback only`);
    return { status: { state, hint }, authority: undefined, close: async () => undefined };
  };

  let statusOutput: string;
  try {
    statusOutput = (await command(["status", "--json"])).stdout;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return fail("not-installed", "Install Tailscale and put its CLI on PATH.");
    return fail("error", messageOf(error));
  }

  let node: StatusJson;
  try {
    // Plain JSON.parse: this toolchain's lib predates JSON.parse's source-text reviver context, so a UserID beyond
    // Number.MAX_SAFE_INTEGER would lose precision. `server.tailscale.allow` sidesteps the owner lookup when that matters.
    node = JSON.parse(statusOutput) as StatusJson;
  } catch {
    return fail("error", "could not parse tailscale status --json output");
  }
  if (node.BackendState !== "Running") return fail("not-running", "Start Tailscale and log in (tailscale up).");

  const dns = node.Self?.DNSName?.replace(/\.$/, "");
  if (!dns) return fail("error", "tailscale status --json is missing Self.DNSName; check MagicDNS in the admin console.");

  const allow = options.allow ?? ownerLoginOf(node);
  if (allow === undefined) return fail("error", "could not read the machine owner's login from tailscale status --json; set server.tailscale.allow.");

  if (!node.CertDomains?.length) return fail("https-disabled", "Enable HTTPS certificates in the Tailscale admin console.");

  let serve: ServeJson;
  try {
    serve = JSON.parse((await command(["serve", "status", "--json"])).stdout) as ServeJson;
  } catch (error) {
    return fail("error", messageOf(error));
  }

  const mapping = mappingOf(serve, dns, port);
  if (mapping.foreign) return fail("port-conflict", `Tailscale Serve port ${port} is used by a mapping we cannot adopt; resolve the conflict without changing other Serve mappings.`);
  if (mapping.proxy !== undefined && mapping.proxy !== localTarget)
    return fail("port-conflict", `Tailscale Serve already maps ${dns}:${port} to ${mapping.proxy}; resolve the conflict without changing other Serve mappings.`);

  if (mapping.proxy === undefined) {
    try {
      await command(["serve", "--bg", "--yes", `--https=${port}`, localTarget]);
    } catch (error) {
      return fail("error", operatorHint(error) ?? messageOf(error).slice(0, 500));
    }
  }

  const url = `https://${dns}:${port}`;
  log(`pivot-supervisor: tailnet ready on ${url} for ${allow.join(", ")}`);
  return {
    status: { state: "ready", url, allow },
    authority: { dns, port, allow },
    close: async () => {
      try {
        const current = JSON.parse((await command(["serve", "status", "--json"])).stdout) as ServeJson;
        if (mappingOf(current, dns, port).proxy === localTarget) await command(["serve", `--https=${port}`, "off"]);
      } catch (error) {
        // Best effort: the supervisor's own shutdown must not fail because Tailscale is unreachable.
        log(`pivot-supervisor: could not remove the Tailscale Serve mapping: ${messageOf(error)}`);
      }
    },
  };
}

/** The authority a generation inherits, or undefined when the supervisor published nothing. */
export function authorityFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): TailnetAuthority | undefined {
  const raw = env[TAILNET_ENV];
  if (raw === undefined || raw === "") return undefined;
  try {
    const parsed = JSON.parse(raw) as Partial<TailnetAuthority>;
    if (typeof parsed.dns !== "string" || typeof parsed.port !== "number" || !Array.isArray(parsed.allow)) return undefined;
    return { dns: parsed.dns, port: parsed.port, allow: parsed.allow.filter((login): login is string => typeof login === "string") };
  } catch {
    return undefined;
  }
}
