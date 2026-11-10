// Publishes the console on the operator's tailnet via Tailscale Serve, and admits the remote requests that
// result. Off by default; `startTailnet` runs one attempt at console startup, never polls or retries. Mirrors
// ~/src/lab/ultimate/extensions/tailscale (server.ts, request-security.ts) without its multi-project port registry:
// this console always serves on its own already-bound local port, so there is nothing to hand off or recover.
import { execFile } from "node:child_process";
import type { IncomingHttpHeaders } from "node:http";
import { promisify } from "node:util";

const run = promisify(execFile);

export type TailnetStatus =
  | { readonly state: "off" }
  | { readonly state: "ready"; readonly url: string; readonly allow: readonly string[] }
  | {
      readonly state: "not-installed" | "not-running" | "https-disabled" | "port-conflict" | "error";
      readonly hint: string;
    };

export interface TailnetAuthority {
  readonly dns: string;
  readonly port: number;
  readonly allow: readonly string[];
}

export interface TailnetOptions {
  readonly enabled: boolean;
  // Overrides the default allowlist (the machine owner's Tailscale login).
  readonly allow?: readonly string[];
  readonly localPort: number;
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

function parseStatus(raw: string): StatusJson {
  // Plain JSON.parse: this toolchain's lib predates JSON.parse's source-text reviver context, so a UserID beyond
  // Number.MAX_SAFE_INTEGER would lose precision. `--allow` sidesteps the owner lookup entirely when that matters.
  return JSON.parse(raw) as StatusJson;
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
  const port = options.localPort;
  const localTarget = `http://127.0.0.1:${port}`;
  const command = (args: readonly string[]) => run(cli, args, { timeout: 15_000, maxBuffer: 1024 * 1024 });

  const fail = (state: Exclude<TailnetStatus["state"], "off" | "ready">, hint: string): TailnetHandle => {
    log(`pivot console: tailscale ${state} - ${hint}`);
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
    node = parseStatus(statusOutput);
  } catch {
    return fail("error", "could not parse tailscale status --json output");
  }
  if (node.BackendState !== "Running") return fail("not-running", "Start Tailscale and log in (tailscale up).");

  const dns = node.Self?.DNSName?.replace(/\.$/, "");
  if (!dns) return fail("error", "tailscale status --json is missing Self.DNSName; check MagicDNS in the admin console.");

  const allow = options.allow ?? ownerLoginOf(node);
  if (allow === undefined) return fail("error", "could not read the machine owner's login from tailscale status --json; pass --allow.");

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

  const authority: TailnetAuthority = { dns, port, allow };
  const url = `https://${dns}:${port}`;
  return {
    status: { state: "ready", url, allow },
    authority,
    close: async () => {
      try {
        const current = JSON.parse((await command(["serve", "status", "--json"])).stdout) as ServeJson;
        if (mappingOf(current, dns, port).proxy === localTarget) await command(["serve", `--https=${port}`, "off"]);
      } catch (error) {
        // Best effort: the local console's own shutdown must not fail because Tailscale is unreachable.
        log(`pivot console: could not remove the Tailscale Serve mapping: ${messageOf(error)}`);
      }
    },
  };
}

/** Tailscale Serve sets these forwarding headers; their presence, not the client's claimed Host or Origin, is what makes a request remote. */
export function proxied(headers: IncomingHttpHeaders): boolean {
  return ["x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "forwarded"].some((key) => headers[key] !== undefined);
}

export interface RemoteAdmission {
  readonly admitted: boolean;
  readonly login?: string;
}

// Pure over (headers, registered authority, allow list): a remote request is admitted only when Tailscale is ready,
// Host matches the registered authority exactly, a present Origin matches the registered https origin, and
// `tailscale-user-login` (set by Serve itself, never by the client) is on the allowlist.
export function admitRemote(headers: IncomingHttpHeaders, authority: TailnetAuthority | undefined): RemoteAdmission {
  if (!authority) return { admitted: false };
  if (headers.host !== `${authority.dns}:${authority.port}`) return { admitted: false };
  const origin = headers.origin;
  if (typeof origin === "string" && origin !== `https://${authority.dns}:${authority.port}`) return { admitted: false };
  const login = headers["tailscale-user-login"];
  if (typeof login !== "string" || !authority.allow.includes(login)) return { admitted: false };
  return { admitted: true, login };
}
