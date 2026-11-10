import { join } from "node:path";
import { pivotPaths, stateDirOf } from "@pivot/host";
import { DEFAULT_PORT, startConsoleServer } from "./server.ts";

function argOf(name: string): string | undefined {
  const flag = `--${name}`;
  const args = process.argv.slice(2);
  const at = args.indexOf(flag);
  if (at >= 0) return args[at + 1];
  const eq = args.find((arg) => arg.startsWith(`${flag}=`));
  return eq?.slice(flag.length + 1);
}

const port = (() => {
  const raw = argOf("port");
  if (raw === undefined) return DEFAULT_PORT;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0 || value > 65535) throw new Error(`--port must be an integer port, got "${raw}"`);
  return value;
})();

const socketPath = argOf("socket") ?? join(stateDirOf(pivotPaths(process.env).botDir), "operator.sock");

await startConsoleServer({ port, socketPath, log: (line) => console.log(line) });
