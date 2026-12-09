// Executor shells never inherit Pivot's process environment. Only an allowlist passes, and HOME points at the
// agent's own home so tools that read ~ do not find Pivot's state.

const BASE_ENV_KEYS: readonly string[] = ["PATH", "HOME", "LANG", "TMPDIR"];

// How this host runs tests and checks: which port its one slot listens on, and how the test scripts bound a run. They
// pass, so an Executor's `pnpm run check` and the host's own checks queue on the same slot instead of two. Not
// PIVOT_CHECK_LOCK itself: a command must not be able to skip the slot.
const TEST_ENV_KEYS: readonly string[] = ["PIVOT_CHECK_LOCK_PORT", "PIVOT_CHECK_LOCK_MAX_SECONDS", "PIVOT_TEST_CONCURRENCY", "PIVOT_TEST_TIMEOUT_MS"];

export interface ShellEnvConfig {
  readonly agentHome: string;
  // The pnpm store this tree was installed from (`HostServices.pnpmStoreDir`). Absent: pnpm resolves its own default.
  readonly pnpmStoreDir?: string;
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
  // pnpm reads its store out of HOME unless it is told otherwise, and a tree installed from another store is one it
  // rebuilds; with no terminal to confirm that, the rebuild aborts (ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY). An
  // Executor's HOME is the agent home while its worktree's packages came from the person's store, so the store is named
  // here instead and HOME stops deciding it. `pnpm_config_store_dir`, not `npm_config_store_dir`: pnpm 11.8.0 read the
  // first and ignored the second when both were measured with the agent home as HOME.
  if (config.pnpmStoreDir !== undefined) env.pnpm_config_store_dir = config.pnpmStoreDir;
  env.PIVOT_AGENT_SESSION = "1";
  return env;
}
