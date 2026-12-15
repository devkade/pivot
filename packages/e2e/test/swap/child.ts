// One Pivot generation, as the supervisor sees it: the real host assembly (preparePivotHost) on a real SQLite file,
// a real HTTP server, and the real IPC protocol. main.ts's own wiring, with its settings file replaced by flags so
// the test can make a generation fail to prepare.
//
//   node child.ts --dir <dir> --name <label> [--fail-prepare] [--standby] [--drain-ms <ms>]
//   env PIVOT_PUBLIC_PORT=<port the proxy owns>
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { isSupervisorMessage, preparePivotHost, type ChildMessage, type PivotHost } from "@pivot/host";
import { fauxModels, say, scripted } from "../kit.ts";

const { values } = parseArgs({ options: { dir: { type: "string" }, name: { type: "string" }, "fail-prepare": { type: "boolean" }, standby: { type: "boolean" }, "drain-ms": { type: "string" } } });
const dir = values.dir!;
const name = values.name ?? "generation";
// Work that is still in flight when the drain is asked for: what a handover can wait out, and must not wait out forever.
const drainMs = Number(values["drain-ms"] ?? 0);
const send = (message: ChildMessage): void => void (process.send && process.connected && process.send(message));
// Who held the database and when: the test reads this back to prove two generations never overlap on it.
const record = (event: string): void => appendFileSync(join(dir, "database.log"), `${event} ${name}\n`);

// A compose or bind failure happens here, before anything opens: exactly what the overlap must survive.
if (values["fail-prepare"]) {
  console.error(`${name}: an extension failed to compose`);
  process.exit(1);
}

const main = scripted(() => say("nothing to do"));
const { config: models } = fauxModels(main, main);
const prepared = await preparePivotHost({
  ...models,
  openStorage: async () => {
    record("open");
    return openNodeSqliteStorage(join(dir, "pivot.sqlite"));
  },
  extensions: [],
  messengers: [],
  builtinExecutor: { workRoot: join(dir, "work"), agentHome: join(dir, "home") },
  server: {
    staticDir: join(dir, "dist"),
    identity: { instance: name, home: dir, defaultHome: false },
    door: { kind: "loopback", port: Number(process.env.PIVOT_PUBLIC_PORT) },
  },
});
send({ type: "prepared", listenPort: prepared.serverPort ?? null });

let host: PivotHost | undefined;
let go!: () => void;
const told = new Promise<void>((resolve) => (go = resolve));
process.on("message", (message: unknown) => {
  if (!isSupervisorMessage(message)) return;
  if (message.type === "go") return go();
  if (message.type === "drain") {
    const { id } = message;
    void host!.current()!.drain(AbortSignal.timeout(30000)).then(
      async () => {
        if (drainMs) await new Promise((resolve) => setTimeout(resolve, drainMs));
        send({ type: "drained", id });
      },
      () => send({ type: "drain-failed", id }),
    );
    return;
  }
  if (message.type === "resume") return host?.current()?.resume();
  if (message.type === "activate") {
    void host!.current()!.activate().then(() => send({ type: "activated" }));
    return;
  }
  if (message.type !== "release") return;
  void (async () => {
    await host?.close();
    record("close");
    send({ type: "released" });
    process.exit(0);
  })();
});

// main.ts's own shutdown: without it the supervisor waits out its grace period and kills the process.
const close = async (): Promise<never> => {
  await host?.close();
  record("close");
  process.exit(0);
};
process.once("SIGTERM", () => void close());
process.once("SIGINT", () => void close());

await told;
host = await prepared.go(values.standby === true);
send({ type: "ready", listenPort: prepared.serverPort ?? null });
await host.done;
