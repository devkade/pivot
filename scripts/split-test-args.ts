export function splitTestArgs(argv: readonly string[]): { args: readonly string[]; passthrough: readonly string[] } {
  const sep = argv.indexOf("--");
  return sep < 0 ? { args: argv, passthrough: [] } : { args: argv.slice(0, sep), passthrough: argv.slice(sep + 1) };
}

// `node --test` runs `availableParallelism() - 1` files at once by default: 9 on a 10-core host, each with the child
// processes its tests start. The machine slot lets one run in at a time; this bounds that one run, and any run that
// reaches the test scripts without the slot.
export const DEFAULT_TEST_CONCURRENCY = 4;

// Node gives a test no time limit by default. On 2026-12-04 a test that left an fs.watch open never ended and held the
// machine's slot for about 27 minutes. A test that sets its own `timeout` keeps it (the kill tests set 10 minutes). A
// timeout alone ends the test but not its file's process, which the open handle keeps alive; `--test-force-exit` ends a
// file's process once its tests are done (measured: 2.5 s instead of never, the run failing with the test cancelled).
export const DEFAULT_TEST_TIMEOUT_MS = 300_000;

const positive = (name: string, value: string): string => {
  if (!/^[1-9]\d*$/.test(value)) throw new RangeError(`${name}: ${value} is not a positive whole number`);
  return value;
};

/**
 * `node --test` flags: the passthrough, after a `--test-concurrency` (PIVOT_TEST_CONCURRENCY), a `--test-timeout`
 * (PIVOT_TEST_TIMEOUT_MS) and `--test-force-exit` for each one it does not name itself.
 */
export function testRunnerArgs(passthrough: readonly string[], env: NodeJS.ProcessEnv = process.env): readonly string[] {
  const names = (flag: string): boolean => passthrough.some((arg) => arg === flag || arg.startsWith(`${flag}=`));
  const concurrency = names("--test-concurrency") ? [] : [`--test-concurrency=${positive("PIVOT_TEST_CONCURRENCY", env.PIVOT_TEST_CONCURRENCY ?? String(DEFAULT_TEST_CONCURRENCY))}`];
  const timeout = names("--test-timeout") ? [] : [`--test-timeout=${positive("PIVOT_TEST_TIMEOUT_MS", env.PIVOT_TEST_TIMEOUT_MS ?? String(DEFAULT_TEST_TIMEOUT_MS))}`];
  const forceExit = names("--test-force-exit") ? [] : ["--test-force-exit"];
  return [...concurrency, ...timeout, ...forceExit, ...passthrough];
}
