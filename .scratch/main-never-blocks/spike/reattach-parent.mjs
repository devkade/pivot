// Stand-in for a Pivot process: starts two jobs in their own process groups, then waits to be killed.
//   piped: stdout is a pipe to this process (what env.exec does today)
//   file:  stdout and stderr go to a file, exit code to a file (the re-adoptable form)
// Writes their pids to <dir>/pids.json. Usage: node reattach-parent.mjs <dir>
import { spawn } from "node:child_process";
import { openSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
// Both print a line every 0.5 s for 6 s, so a dead reader is noticed at the next write.
const loop = 'for i in $(seq 1 12); do echo "tick $i"; sleep 0.5; done';

const piped = spawn("/bin/sh", ["-c", loop], { detached: true, stdio: ["ignore", "pipe", "pipe"] });
piped.stdout.on("data", () => {});

const out = openSync(join(dir, "file.out"), "a");
const file = spawn("/bin/sh", ["-c", `${loop}; echo $? > ${join(dir, "file.exit")}`], { detached: true, stdio: ["ignore", out, out] });
file.unref();

writeFileSync(join(dir, "pids.json"), JSON.stringify({ parent: process.pid, piped: piped.pid, file: file.pid }));
setInterval(() => {}, 1000);
