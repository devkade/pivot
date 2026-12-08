#!/usr/bin/env node
// The whole e2e suite: `pnpm run test:e2e [-- <node --test flags>]`. It goes through the machine's slot (machine-slot.ts,
// around this script in package.json) and through the same flags every other test script passes, so a run can name its
// own `--test-concurrency`, `--test-timeout` or `--test-shard` and keep it. `pnpm run check` reaches it through `pnpm test`.
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { splitTestArgs, testRunnerArgs } from "./split-test-args.ts";
import { withoutRepository } from "./git-env.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// What `node --test` accepts from a caller here. `pnpm run test:e2e -- <flags>` appends the flags to the package
// script's own command line, so they arrive as bare arguments with no `--` of their own: a `--`-only reading refused
// every one of them and the suite never ran (a failed review finding on the first commit of this branch).
const TEST_FLAG = /^--test(-|$)/;
// node --test options that take a value, which a caller may write as `--test-concurrency 2` instead of
// `--test-concurrency=2` (node's own parser accepts both). A value after one of these is the option's, not a stray word.
const VALUED = new Set([
  "--test-concurrency",
  "--test-timeout",
  "--test-shard",
  "--test-name-pattern",
  "--test-skip-pattern",
  "--test-reporter",
  "--test-reporter-destination",
  "--test-coverage-include",
  "--test-coverage-exclude",
  "--test-coverage-branches",
  "--test-coverage-functions",
  "--test-coverage-lines",
]);

export interface E2EArgs {
  /** The node --test flags to pass, or nothing. */
  readonly passthrough: readonly string[];
  /** Set when an argument is not one: the message to print and exit 2 with. */
  readonly error?: string;
}

/** The `node --test` flags a run names, with or without a `--` separator in front of them. */
export function e2eArgs(argv: readonly string[]): E2EArgs {
  const { args, passthrough } = splitTestArgs(argv);
  // After an explicit `--`, everything there is the runner's. Without one, each argument must be a node --test flag, or
  // the value of a flag that takes one: `--test-concurrency 2` is how node itself takes that pair, and the equals form
  // alone would refuse it before any suite started (a review finding).
  const refused: string[] = [];
  if (passthrough.length === 0) {
    for (let i = 0; i < args.length; i += 1) {
      const arg = args[i]!;
      if (TEST_FLAG.test(arg)) {
        // A flag written without `=` takes the next argument as its value.
        if (!arg.includes("=") && VALUED.has(arg)) i += 1;
        continue;
      }
      refused.push(arg);
    }
  }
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
