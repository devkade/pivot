// The dev server's way to a running Pivot: `/api` goes to the host, and the host admits a write only when its Origin is
// the host's own address. The proxy therefore says it is the host, but only for a caller that is the dev page itself.
// A write that arrives with a missing, `null` or foreign Origin is a page on another site (or a script) using the dev
// port as a way past the host's check, so it is refused here with 403 before any rewrite happens. CORS limits who may
// read a reply, not who may send a write, which is why the refusal is the proxy's and not the browser's.
import type { IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import type { Plugin } from "vite";

const SAFE_METHODS = new Set(["GET", "HEAD"]);
const LOOPBACK_NAMES = ["127.0.0.1", "localhost", "[::1]"];

/** The dev page's own origins: this server's port on each loopback name a browser may use for it. */
function devOrigins(port: number): string[] {
  return LOOPBACK_NAMES.map((name) => `http://${name}:${port}`);
}

/** The Origin header's value, or undefined when the request carries none (a repeated header is not a single origin). */
function originOf(request: IncomingMessage): string | undefined {
  const origin = request.headers.origin;
  return typeof origin === "string" ? origin : undefined;
}

export function devApi(host: string): Plugin {
  let port = 0;
  const fromDevPage = (request: IncomingMessage): boolean => {
    const origin = originOf(request);
    return origin !== undefined && devOrigins(port).includes(origin);
  };
  return {
    name: "pivot-dev-api",
    apply: "serve",
    config: () => ({
      server: {
        proxy: {
          "/api": {
            target: host,
            changeOrigin: true,
            configure: (proxy) => {
              // Reads without an Origin (an EventSource, a plain fetch) are the dev page's too; a read from elsewhere keeps its own Origin.
              proxy.on("proxyReq", (proxied, request) => {
                if (fromDevPage(request) || (originOf(request) === undefined && SAFE_METHODS.has(request.method ?? "GET"))) proxied.setHeader("origin", host);
              });
            },
          },
        },
      },
    }),
    configureServer(server) {
      // Before Vite's own middlewares, so the proxy never sees a refused write.
      server.middlewares.use("/api", (request, response, next) => {
        port = (server.httpServer?.address() as AddressInfo | null)?.port ?? port;
        if (SAFE_METHODS.has(request.method ?? "GET") || fromDevPage(request)) return next();
        response.writeHead(403, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { code: "forbidden", message: "the dev proxy admits a write only from the dev page's own origin" } }));
      });
    },
  };
}
