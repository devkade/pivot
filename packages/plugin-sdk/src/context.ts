import type { Report } from "./report.ts";

export interface PluginCore {
  report(report: Report): Promise<void>;
}

export interface PluginContext {
  readonly core: PluginCore;
}
