#!/usr/bin/env node
// The whole e2e suite: `npm run test:e2e [-- <node --test flags>]`. It goes through the machine's slot (machine-slot.ts,
// around this script in package.json) and through the same flags every other test script passes, so a run can name its
// own `--test-concurrency`, `--test-timeout` or `--test-shard` and keep it. `npm run check` reaches it through `npm test`.
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { splitTestArgs, testRunnerArgs } from "./split-test-args.ts";
import { withoutRepository } from "./git-env.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function main(argv: readonly string[]): number {
  const { args, passthrough } = splitTestArgs(argv);
  if (args.length > 0) {
    console.error(`test-e2e: only node --test flags go after --; ${args.join(" ")} is not one`);
    return 2;
  }
  // The same boundary sanitizing as the other test doors, so a hook that reaches this one cannot pass its repository on.
  const env = withoutRepository({ ...process.env, NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE ?? join(tmpdir(), "pivot-node-compile-cache") });
  const result = spawnSync(process.execPath, ["--test", ...testRunnerArgs(passthrough), "packages/e2e/test/**/*.test.ts"], { cwd: ROOT, env, stdio: "inherit" });
  return result.status ?? 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
