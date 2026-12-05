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

// What `node --test` accepts from a caller here. `npm run test:e2e -- <flags>` appends the flags to the package
// script's own command line, so they arrive as bare arguments with no `--` of their own: a `--`-only reading refused
// every one of them and the suite never ran (a failed review finding on the first commit of this branch).
const TEST_FLAG = /^--test(-|$)/;

export interface E2EArgs {
  /** The node --test flags to pass, or nothing. */
  readonly passthrough: readonly string[];
  /** Set when an argument is not one: the message to print and exit 2 with. */
  readonly error?: string;
}

/** The `node --test` flags a run names, with or without the `--` separator npm keeps. */
export function e2eArgs(argv: readonly string[]): E2EArgs {
  const { args, passthrough } = splitTestArgs(argv);
  // After an explicit `--`, everything there is the runner's; without one, each bare argument must be a node --test flag.
  const refused = passthrough.length > 0 ? [] : args.filter((arg) => !TEST_FLAG.test(arg));
  if (refused.length > 0) return { passthrough, error: `test-e2e: only node --test flags go after --; ${refused.join(" ")} is not one` };
  return { passthrough: [...args, ...passthrough] };
}

function main(argv: readonly string[]): number {
  const { passthrough, error } = e2eArgs(argv);
  if (error !== undefined) {
    console.error(error);
    return 2;
  }
  // The same boundary sanitizing as the other test doors, so a hook that reaches this one cannot pass its repository on.
  const env = withoutRepository({ ...process.env, NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE ?? join(tmpdir(), "pivot-node-compile-cache") });
  const result = spawnSync(process.execPath, ["--test", ...testRunnerArgs(passthrough), "packages/e2e/test/**/*.test.ts"], { cwd: ROOT, env, stdio: "inherit" });
  return result.status ?? 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
