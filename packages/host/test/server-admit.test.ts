import assert from "node:assert/strict";
import { test } from "node:test";
import { admit, allowed, type Admission, type Door } from "../src/server/admit.ts";
import { AUTH, WRITES, type RequestKind } from "../src/server/request.ts";

const LOOPBACK: Door = { kind: "loopback", port: 4780 };
const TAILNET: Door = { kind: "tailnet", port: 443, dns: "box.tail.ts.net", allow: ["owner@example.com"] };
const FUNNEL: Door = { kind: "funnel", dns: "box.tail.ts.net" };

const person = (kind: RequestKind) => ({ kind });
const publicRoute = { kind: "webhook" as const, route: { trust: "public" as const } };
const doorRoute = { kind: "webhook" as const, route: { trust: "door" as const } };

test("admit: a loopback door takes the loopback authority and nothing else", () => {
  assert.deepEqual(admit({ host: "127.0.0.1:4780" }, LOOPBACK), { kind: "local", originOk: false });
  assert.deepEqual(admit({ host: "localhost:4780", origin: "http://localhost:4780" }, LOOPBACK), { kind: "local", originOk: true });
  assert.deepEqual(admit({ host: "127.0.0.1:4780", origin: "https://evil.example" }, LOOPBACK), { kind: "local", originOk: false });
  assert.equal(admit({ host: "rebind.example:4780" }, LOOPBACK).kind, "refused", "a DNS-rebinding Host is not loopback");
  assert.equal(admit({ host: "127.0.0.1:9999" }, LOOPBACK).kind, "refused", "another port's authority");
  assert.equal(admit({ host: "127.0.0.1:4780", "x-forwarded-for": "100.64.0.2" }, LOOPBACK).kind, "refused", "a forwarded request on a local-only door");
});

test("admit: a tailnet door needs the authority, an allowed login and a matching Origin", () => {
  const headers = { host: "box.tail.ts.net:443", "x-forwarded-for": "100.64.0.2", "tailscale-user-login": "owner@example.com" };
  assert.deepEqual(admit(headers, TAILNET), { kind: "tailnet", login: "owner@example.com", originOk: false });
  assert.deepEqual(admit({ ...headers, origin: "https://box.tail.ts.net:443" }, TAILNET), { kind: "tailnet", login: "owner@example.com", originOk: true });
  assert.equal(admit({ ...headers, origin: "https://evil.example" }, TAILNET).kind, "refused", "an Origin that is not the authority");
  assert.equal(admit({ ...headers, "tailscale-user-login": "guest@example.com" }, TAILNET).kind, "refused", "a login outside the allowlist");
  assert.equal(admit({ ...headers, "tailscale-user-login": undefined }, TAILNET).kind, "refused", "no login header at all");
  assert.equal(admit({ ...headers, host: "other.tail.ts.net:443" }, TAILNET).kind, "refused", "another authority");
  assert.deepEqual(admit({ host: "127.0.0.1:443" }, TAILNET), { kind: "local", originOk: false }, "the same door still serves loopback");
  assert.equal(
    admit({ ...headers, host: "127.0.0.1:443" }, TAILNET).kind,
    "refused",
    "a forwarded request claiming the loopback authority is never local",
  );
});

test("admit: a tailnet door on 443 takes the default-port form a browser sends", () => {
  // A browser serializes https://box.tail.ts.net:443/ without the port: that is the Host and Origin it sends.
  const url = new URL("https://box.tail.ts.net:443/");
  const headers = { "x-forwarded-for": "100.64.0.2", "tailscale-user-login": "owner@example.com" };
  const tailnet = (originOk: boolean): Admission => ({ kind: "tailnet", login: "owner@example.com", originOk });
  assert.deepEqual(admit({ ...headers, host: url.host }, TAILNET), tailnet(false));
  assert.deepEqual(admit({ ...headers, host: url.host, origin: url.origin }, TAILNET), tailnet(true));
  assert.deepEqual(admit({ ...headers, host: "box.tail.ts.net:443", origin: url.origin }, TAILNET), tailnet(true));
  assert.deepEqual(admit({ ...headers, host: url.host, origin: "https://box.tail.ts.net:443" }, TAILNET), tailnet(true));
  const other: Door = { ...TAILNET, port: 8443 };
  assert.equal(admit({ ...headers, host: "box.tail.ts.net" }, other).kind, "refused", "the bare name is port 443, not this one");
  assert.equal(
    admit({ ...headers, host: "box.tail.ts.net:8443", origin: "https://box.tail.ts.net" }, other).kind,
    "refused",
    "an Origin on 443 is not this port's",
  );
});

test("admit: a Funnel door identifies nobody and takes only its own authority", () => {
  assert.deepEqual(admit({ host: "box.tail.ts.net", "x-forwarded-for": "203.0.113.5" }, FUNNEL), { kind: "public" });
  assert.deepEqual(admit({ host: "box.tail.ts.net:443" }, FUNNEL), { kind: "public" });
  assert.equal(admit({ host: "evil.example" }, FUNNEL).kind, "refused");
});

test("the admission table: who may ask for what, over every request kind", () => {
  const local: Admission = { kind: "local", originOk: false };
  const localWithOrigin: Admission = { kind: "local", originOk: true };
  const tailnet: Admission = { kind: "tailnet", login: "owner@example.com", originOk: true };
  const funnel: Admission = { kind: "public" };
  const refused: Admission = { kind: "refused", why: "not a loopback request" };

  for (const kind of Object.keys(AUTH) as RequestKind[]) {
    const request = kind === "webhook" ? publicRoute : person(kind);
    assert.equal(allowed(request, refused)?.code, "forbidden", `${kind} is refused when the door refused`);
    if (AUTH[kind] === "push") continue;
    assert.equal(allowed(request, funnel)?.code, "forbidden", `${kind} is a person route, so Funnel may not ask for it`);
    assert.equal(allowed(request, localWithOrigin), undefined, `${kind} from loopback with an Origin`);
    assert.equal(allowed(request, tailnet), undefined, `${kind} from an admitted tailnet login`);
    assert.equal(
      allowed(request, local) === undefined,
      !WRITES[kind],
      `${kind} without an Origin is allowed exactly when it does not write`,
    );
  }

  assert.equal(allowed(publicRoute, funnel), undefined, "a public webhook route is what Funnel exists for");
  assert.equal(allowed(doorRoute, funnel)?.code, "not_found", "a door-only webhook route does not exist over Funnel");
  assert.equal(allowed(doorRoute, local), undefined, "a door-only route is reachable from the door");
  assert.equal(allowed(publicRoute, local), undefined, "a public route is reachable from the door too");
});

test("every request kind states whether it writes and who may call it", () => {
  const kinds = new Set([...Object.keys(WRITES), ...Object.keys(AUTH)]);
  for (const kind of kinds) {
    assert.equal(typeof WRITES[kind as RequestKind], "boolean", `${kind} has a write flag`);
    assert.ok(["person", "push"].includes(AUTH[kind as RequestKind]), `${kind} names who may call it`);
  }
  assert.equal(AUTH.webhook, "push", "the push slot is the only non-person kind");
  assert.ok(WRITES.say && WRITES.deliver && WRITES.configure && WRITES.webhook, "every kind that reaches the core is a write");
});
