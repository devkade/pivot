export function splitTestArgs(argv: readonly string[]): { args: readonly string[]; passthrough: readonly string[] } {
  const sep = argv.indexOf("--");
  return sep < 0 ? { args: argv, passthrough: [] } : { args: argv.slice(0, sep), passthrough: argv.slice(sep + 1) };
}

// `node --test` runs `availableParallelism() - 1` files at once by default: 9 on a 10-core host, each with the child
// processes its tests start. The machine slot lets one run in at a time; this bounds that one run, and any run that
// reaches the test scripts without the slot. `package.json`'s `test:e2e` repeats the default in its shell text.
export const DEFAULT_TEST_CONCURRENCY = 4;

/** `node --test` flags: the passthrough, after a `--test-concurrency` from PIVOT_TEST_CONCURRENCY unless it names one. */
export function testRunnerArgs(passthrough: readonly string[], env: NodeJS.ProcessEnv = process.env): readonly string[] {
  if (passthrough.some((arg) => arg.startsWith("--test-concurrency"))) return passthrough;
  const concurrency = env.PIVOT_TEST_CONCURRENCY ?? String(DEFAULT_TEST_CONCURRENCY);
  if (!/^[1-9]\d*$/.test(concurrency)) throw new RangeError(`PIVOT_TEST_CONCURRENCY: ${concurrency} is not a positive whole number`);
  return [`--test-concurrency=${concurrency}`, ...passthrough];
}
