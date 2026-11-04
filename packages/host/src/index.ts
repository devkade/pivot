export { startPivotHost, workDirEnv, type HostConfig, type PivotHost } from "./assemble.ts";
export { AuthError, credentialReader, loadAuth, type AuthErrorCode } from "./auth.ts";
export { CONFIG_SCHEMA_FILE, configJsonSchema, writeConfigSchema } from "./config-schema.ts";
export { composeFromConfig, type Composed, type ComposeInput } from "./compose.ts";
export {
  CONFIG_EXIT_CODE,
  CONFIG_VERSION,
  ConfigError,
  configPath,
  loadPivotConfig,
  type ConfigErrorCode,
  type LoadConfigOptions,
  type LoadedConfig,
  type LoadedEntry,
} from "./config.ts";
export { HostSetupError, runSetup, type SetupDeps } from "./setup.ts";
export { loadOpencodexModels, OPENCODEX, PREFERRED_MODEL, type HostModels } from "./models.ts";
export { DEFAULT_BACKOFF, runPivot, type Backoff, type RunPivotOptions } from "./open-loop.ts";
export { loadPivotRegistry, type NamedFacet, type PivotRegistry } from "./registry.ts";
export { openTelemetry, TELEMETRY_RETENTION_MS, type HostTelemetry } from "./telemetry.ts";
export { FAILPOINTS, type FailpointName, type PivotProbe, type PivotTestHooks } from "@pivot/core";
export { launchdVars, renderPlist, runLaunchdCommand, type LaunchctlResult, type LaunchdDeps } from "./launchd.ts";
export { attachWatchdogs, watchdogReaderOf, type WatchdogFactory } from "./watchdog.ts";
