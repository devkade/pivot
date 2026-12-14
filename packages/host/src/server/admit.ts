import { AUTH, WRITES, type ApiError, type Request, type RequestKind } from "./request.ts";

// The one statement of the auth matrix. Two pure steps: where the request came in (`admit`), and whether that door may
// ask for this request (`allowed`). Three checks that could drift apart become one table over the Request union.

/** Where a request arrives from. `funnel` exists only when Tailscale Funnel published this port; it admits push only. */
export type Door =
  | { readonly kind: "loopback"; readonly port: number }
  | { readonly kind: "tailnet"; readonly port: number; readonly dns: string; readonly allow: readonly string[] }
  | { readonly kind: "funnel"; readonly dns: string };

/** A login exists only after the allowlist matched, so holding one is the proof. */
export type Admission =
  | { readonly kind: "refused"; readonly why: string }
  | { readonly kind: "local"; readonly originOk: boolean }
  | { readonly kind: "tailnet"; readonly login: string; readonly originOk: boolean }
  // Funnel reaches the public internet: nobody is identified, so only a push route whose extension verifies its sender
  // can be served here.
  | { readonly kind: "public" };

export type Headers = Readonly<Record<string, string | undefined>>;

// A request that passed through Tailscale carries its forwarding headers; a loopback request never does.
const FORWARDED = ["x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "forwarded"];
const proxied = (headers: Headers): boolean => FORWARDED.some((key) => headers[key] !== undefined);

// A local request must name the loopback authority it was sent to. A page on another domain that resolves to
// 127.0.0.1 (DNS rebinding) is same-origin to the browser, but its Host is still that domain.
const loopbackHost = (host: string | undefined, port: number): boolean => host === `127.0.0.1:${port}` || host === `localhost:${port}`;

// A browser drops HTTPS's default port; the bare Host and the Host with :443 name the same authority.
const tailnetHost = (host: string | undefined, dns: string, port: number): boolean => host === `${dns}:${port}` || (port === 443 && host === dns);
const HTTPS = "https://";

export function admit(headers: Headers, door: Door): Admission {
  const remote = proxied(headers);
  if (door.kind === "funnel") {
    if (headers.host !== door.dns && headers.host !== `${door.dns}:443`) return { kind: "refused", why: "the Host is not this Funnel authority" };
    return { kind: "public" };
  }
  if (!remote) {
    if (!loopbackHost(headers.host, door.port)) return { kind: "refused", why: "not a loopback request" };
    const origin = headers.origin;
    return { kind: "local", originOk: origin === `http://127.0.0.1:${door.port}` || origin === `http://localhost:${door.port}` };
  }
  if (door.kind === "loopback") return { kind: "refused", why: "this door serves loopback only" };
  if (!tailnetHost(headers.host, door.dns, door.port)) return { kind: "refused", why: "the Host is not this tailnet authority" };
  const login = headers["tailscale-user-login"];
  if (typeof login !== "string" || !door.allow.includes(login)) return { kind: "refused", why: "the Tailscale login is not allowed here" };
  const origin = headers.origin;
  if (origin !== undefined && !(origin.startsWith(HTTPS) && tailnetHost(origin.slice(HTTPS.length), door.dns, door.port))) {
    return { kind: "refused", why: "the Origin is not this tailnet authority" };
  }
  return { kind: "tailnet", login, originOk: origin !== undefined };
}

/** Bind approvals to the admitted local operator or allowlisted login. */
export function personOf(admission: Admission): string | undefined {
  if (admission.kind === "local") return "local";
  if (admission.kind === "tailnet") return `tailnet:${admission.login}`;
  return undefined;
}

type Checked = Pick<Request, "kind"> & { readonly route?: { readonly trust: "door" | "public" } };

/** Whether this admission may ask for this request. `undefined`: it may. */
export function allowed(request: Checked, admission: Admission): ApiError | undefined {
  if (admission.kind === "refused") return { code: "forbidden", message: admission.why };
  const kind: RequestKind = request.kind;
  if (AUTH[kind] === "push") {
    // A route the extension did not mark `public` is door-only: a Funnel request may never reach it.
    if (admission.kind === "public" && request.route?.trust !== "public") return { code: "not_found", message: "no such route" };
    return undefined;
  }
  // Every person route needs a person: Funnel identifies nobody.
  if (admission.kind === "public") return { code: "forbidden", message: "this door serves webhooks only" };
  if (WRITES[kind] && !admission.originOk) return { code: "forbidden", message: "bad or missing Origin" };
  return undefined;
}
