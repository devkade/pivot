// Executor shells never inherit Pivot's process environment. Only an allowlist passes, and HOME points at the
// agent's own home so tools that read ~ do not find Pivot's state.

const BASE_ENV_KEYS: readonly string[] = ["PATH", "HOME", "LANG", "TMPDIR"];

export interface ShellEnvConfig {
  readonly agentHome: string;
  readonly extraEnv?: readonly string[];
}

export function shellEnv(
  processEnv: Readonly<Record<string, string | undefined>>,
  config: ShellEnvConfig,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of [...BASE_ENV_KEYS, ...(config.extraEnv ?? [])]) {
    const value = processEnv[key];
    if (value !== undefined) env[key] = value;
  }
  env.HOME = config.agentHome;
  env.PIVOT_AGENT_SESSION = "1";
  return env;
}
