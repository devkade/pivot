// Executor shells never inherit Pivot's process environment. Only an allowlist passes, and HOME points at the
// agent's own home so tools that read ~ do not find Pivot's state.

const BASE_ENV_KEYS: readonly string[] = ["PATH", "HOME", "LANG", "TMPDIR"];

// How this host runs tests and checks: which port its one slot listens on, and how the test scripts bound a run. They
// pass, so an Executor's `pnpm run check` and the host's own checks queue on the same slot instead of two. Not
// PIVOT_CHECK_LOCK itself: a command must not be able to skip the slot.
const TEST_ENV_KEYS: readonly string[] = ["PIVOT_CHECK_LOCK_PORT", "PIVOT_CHECK_LOCK_MAX_SECONDS", "PIVOT_TEST_CONCURRENCY", "PIVOT_TEST_TIMEOUT_MS"];

export interface ShellEnvConfig {
  readonly agentHome: string;
  readonly extraEnv?: readonly string[];
}

export function shellEnv(
  processEnv: Readonly<Record<string, string | undefined>>,
  config: ShellEnvConfig,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of [...BASE_ENV_KEYS, ...TEST_ENV_KEYS, ...(config.extraEnv ?? [])]) {
    const value = processEnv[key];
    if (value !== undefined) env[key] = value;
  }
  env.HOME = config.agentHome;
  env.PIVOT_AGENT_SESSION = "1";
  return env;
}
