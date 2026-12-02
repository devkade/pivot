// The dev server's `/api` proxy (dev-proxy.ts): the host's own Origin is lent only to the dev page itself.
import assert from "node:assert/strict";
import { createServer as createHttp, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { createServer, type ViteDevServer } from "vite";
import { devApi } from "../dev-proxy.ts";

let host: ReturnType<typeof createHttp>;
let dev: ViteDevServer;
let base = "";
const seen: { method: string; origin: string | undefined }[] = [];

before(async () => {
  host = createHttp((request: IncomingMessage, response) => {
    seen.push({ method: request.method ?? "", origin: request.headers.origin });
    response.writeHead(204).end();
  });
  await new Promise<void>((resolve) => host.listen(0, "127.0.0.1", resolve));
  const hostUrl = `http://127.0.0.1:${(host.address() as AddressInfo).port}`;
  dev = await createServer({ configFile: false, logLevel: "silent", appType: "custom", plugins: [devApi(hostUrl)], server: { host: "127.0.0.1", port: 0 } });
  await dev.listen();
  base = `http://127.0.0.1:${(dev.httpServer!.address() as AddressInfo).port}`;
});

after(async () => {
  await dev.close();
  await new Promise<void>((resolve) => host.close(() => resolve()));
});

const post = (origin: string | undefined): Promise<Response> => fetch(`${base}/api/tickets/t1/stop`, { method: "POST", headers: origin === undefined ? {} : { origin } });

test("a write with a foreign, null or missing Origin is refused before it reaches the host", async () => {
  seen.length = 0;
  for (const origin of ["https://evil.example", "null", `${base}.evil.example`, "http://127.0.0.1:1", undefined]) {
    assert.equal((await post(origin)).status, 403, String(origin));
  }
  assert.deepEqual(seen, []);
});

test("a write from the dev page's own origin reaches the host as the host's own Origin", async () => {
  seen.length = 0;
  assert.equal((await post(base)).status, 204);
  assert.equal(seen.length, 1);
  assert.match(seen[0]!.origin ?? "", /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.notEqual(seen[0]!.origin, base);
});

test("a read is passed on, and a read from another site keeps its own Origin", async () => {
  seen.length = 0;
  assert.equal((await fetch(`${base}/api/tickets`)).status, 204);
  assert.equal((await fetch(`${base}/api/tickets`, { headers: { origin: "https://evil.example" } })).status, 204);
  assert.equal(seen[1]!.origin, "https://evil.example");
});
