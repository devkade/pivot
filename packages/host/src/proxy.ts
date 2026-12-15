import { connect, createServer, type Server, type Socket } from "node:net";

// The public port, owned by the supervisor (supervisor-cli.ts) and never by a Pivot generation. It copies bytes to
// whichever generation holds the database, and holds connections while none does, so a swap costs a request its
// latency instead of its connection. It parses no HTTP: the only bytes it ever writes itself are the four constant
// 503s below. That is what keeps a change to the API out of the one process only a person restarts (check-deps B12).

// Why nothing can be routed right now. Each answer is a constant, so a held page's retry lands on a sentence rather
// than on a refused connection.
export type Stall =
  // Between generations for longer than the hold queue can cover: the child crashed and is backing off.
  | { readonly kind: "restarting" }
  // The generation that answered said it binds nothing (`server.enabled: false`), so there is nothing to route to.
  | { readonly kind: "disabled" }
  // A swap passed its hold budget (#705): no generation serves yet and the exchange is still running, so a client
  // retries instead of waiting on a handover that keeps it queued.
  | { readonly kind: "handover" }
  // The supervisor gave up starting a generation; `diagnostics` is the line it logged.
  | { readonly kind: "failed"; readonly diagnostics: string };

type Route = { readonly kind: "up"; readonly port: number } | { readonly kind: "held"; readonly cold?: boolean } | Stall;

// Connections held at once while no generation listens. Past it the oldest held connection is answered "restarting",
// which is what a page's own retry already handles.
export const DEFAULT_MAX_PENDING = 64;

// What the proxy keeps of a request it copied to a generation that has not answered yet, so a handover can send it
// again. A larger request is not replayed: its client sees the handover as a reset, as before.
const REPLAY_LIMIT_BYTES = 1024 * 1024;

export interface PortProxy {
  // The port actually bound. It never changes while this process lives: a new `server.port` needs a supervisor restart.
  readonly port: number;
  // Copy to this loopback port, and drain whatever is held. Idempotent for the port already live.
  activate(upstreamPort: number): void;
  // Queue new connections: a generation is starting, stopping or handing over.
  hold(reason?: "crash"): void;
  // Answer held and new connections with this constant until the next `activate`.
  stall(why: Stall): void;
  close(): Promise<void>;
}

export interface PortProxyOptions {
  // 0 takes an ephemeral port, which only a test wants; the supervisor passes `server.port`.
  readonly port: number;
  readonly maxPending?: number;
  readonly log: (line: string) => void;
  readonly logError: (line: string) => void;
}

const BODIES: Readonly<Record<Stall["kind"], string>> = {
  restarting: "Pivot is restarting; retry.",
  disabled: "Pivot's server is off (server.enabled is false); nothing listens behind this port.",
  handover: "Pivot is exchanging processes; retry.",
  failed: "Pivot could not start; the supervisor is waiting for a change.",
};

// A whole HTTP answer written blind, without reading the request: a 503 is valid before the body arrives, and not
// parsing the head is what keeps this file ignorant of the API.
function answer(socket: Socket, why: Stall): void {
  const detail = why.kind === "failed" && why.diagnostics !== "" ? `\n\n${why.diagnostics}` : "";
  const body = `${BODIES[why.kind]}${detail}\n`;
  const head = [
    "HTTP/1.1 503 Service Unavailable",
    "content-type: text/plain; charset=utf-8",
    `content-length: ${Buffer.byteLength(body)}`,
    `x-pivot-stall: ${why.kind}`,
    "connection: close",
    "",
    "",
  ].join("\r\n");
  socket.resume();
  socket.end(head + body);
}

export async function createPortProxy(options: PortProxyOptions): Promise<PortProxy> {
  const maxPending = options.maxPending ?? DEFAULT_MAX_PENDING;
  let route: Route = { kind: "held" };
  const pending: Socket[] = [];
  const open = new Set<Socket>();
  let closing = false;

  // A generation that is handing over closes the connections it has not started answering, and one of those can
  // already hold a request the proxy copied to it. Until the first byte comes back, the proxy keeps what it copied:
  // if the generation then closes having answered nothing, and the port has moved on, the connection goes to the
  // next generation with those bytes sent again, instead of reaching the client as a reset.
  const unanswered = new WeakMap<Socket, { readonly chunks: Buffer[]; ended: boolean }>();

  function pipeTo(socket: Socket, port: number): void {
    const upstream = connect(port, "127.0.0.1");
    open.add(upstream);
    const copied = unanswered.get(socket) ?? { chunks: [], ended: false };
    unanswered.delete(socket);
    let size = copied.chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    let replayable = size <= REPLAY_LIMIT_BYTES;
    let connected = false;
    const keep = (chunk: Buffer): void => {
      if (upstream.bytesRead > 0 || !replayable) return void socket.off("data", keep);
      size += chunk.length;
      if (size > REPLAY_LIMIT_BYTES) replayable = false;
      else copied.chunks.push(chunk);
    };
    const ended = (): void => {
      copied.ended = true;
    };
    upstream.once("connect", () => {
      connected = true;
      for (const chunk of copied.chunks) upstream.write(chunk);
      if (copied.ended) return void upstream.end();
      socket.on("data", keep);
      socket.once("end", ended);
      socket.resume();
      socket.pipe(upstream);
      // Not `pipe`'s own end: a generation that ends without one byte back leaves the client to the close handler.
      upstream.pipe(socket, { end: false });
      upstream.once("end", () => {
        if (upstream.bytesRead > 0) socket.end();
      });
    });
    // The close below decides; an error always ends in one.
    upstream.once("error", () => upstream.destroy());
    upstream.once("close", () => {
      open.delete(upstream);
      socket.off("data", keep);
      socket.off("end", ended);
      if (socket.destroyed) return;
      if (upstream.bytesRead > 0) return void socket.destroy();
      // Nothing came back. The generation the port still names could not be reached: answer for it. It took the
      // connection and closed it: it is the live one, so there is no one else to ask.
      if (route.kind === "up" && route.port === port) {
        if (!connected) answer(socket, { kind: "restarting" });
        else socket.destroy();
        return;
      }
      // The port has moved on since this connection was copied: what was sent goes again, to whoever holds it now.
      if (!replayable) return void socket.destroy();
      socket.unpipe(upstream);
      // A write may have committed even though its response never reached us.
      if (size && !/^GET /.test(Buffer.concat(copied.chunks).toString("ascii", 0, 4))) {
        return answer(socket, { kind: "restarting" });
      }
      socket.pause();
      unanswered.set(socket, copied);
      dispatch(socket);
    });
    socket.once("close", () => upstream.destroy());
  }

  function dispatch(socket: Socket): void {
    if (route.kind === "up") return pipeTo(socket, route.port);
    if (route.kind !== "held") return answer(socket, route);
    socket.pause();
    pending.push(socket);
    const deadline = setTimeout(() => {
      const index = pending.indexOf(socket);
      if (index < 0) return;
      pending.splice(index, 1);
      if (!socket.destroyed) answer(socket, { kind: "restarting" });
    }, route.cold ? 8_000 : 3_000).unref();
    socket.once("close", () => clearTimeout(deadline));
    while (pending.length > maxPending) {
      const oldest = pending.shift();
      if (oldest && !oldest.destroyed) answer(oldest, { kind: "restarting" });
    }
  }

  function drain(): void {
    for (const socket of pending.splice(0)) {
      if (socket.destroyed) continue;
      dispatch(socket);
    }
  }

  const server: Server = createServer((socket) => {
    if (closing) return answer(socket, { kind: "restarting" });
    open.add(socket);
    socket.once("close", () => open.delete(socket));
    socket.on("error", () => socket.destroy());
    dispatch(socket);
  });

  const port = await new Promise<number>((resolve, reject) => {
    server.once("error", (error: NodeJS.ErrnoException) => {
      reject(
        error.code === "EADDRINUSE"
          ? new Error(`port ${options.port} is already in use; another process holds it (settings key server.port)`)
          : error,
      );
    });
    server.listen(options.port, "127.0.0.1", () => {
      const bound = server.address();
      if (bound === null || typeof bound === "string") return reject(new Error("the proxy bound no TCP port"));
      resolve(bound.port);
    });
  });
  options.log(`pivot-supervisor: the public port is 127.0.0.1:${port}`);

  return {
    port,
    activate(upstreamPort) {
      if (route.kind === "up" && route.port === upstreamPort) return;
      route = { kind: "up", port: upstreamPort };
      options.log(`pivot-supervisor: the port now answers from 127.0.0.1:${upstreamPort} (${pending.length} held)`);
      drain();
    },
    hold(reason) {
      if (route.kind === "held") return;
      route = { kind: "held", cold: reason === "crash" };
      options.log("pivot-supervisor: holding connections on the public port");
    },
    stall(why) {
      route = why;
      if (why.kind !== "restarting") options.logError(`pivot-supervisor: the port answers 503 ${why.kind} (${pending.length} held)`);
      drain();
    },
    async close() {
      closing = true;
      for (const socket of pending.splice(0)) socket.destroy();
      for (const socket of open) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
