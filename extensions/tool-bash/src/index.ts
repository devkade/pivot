// The `bash` tool as one entry: the shell command tool and the filtered environment it runs in. Switching this entry
// off (`enabled: false`) is how a deployment loses `bash` and keeps every other tool.
import { createBashTool } from "@earendil-works/pi-durable/tools";
import { arr, obj, opt, str, type Static } from "@earendil-works/pi-schema";
import { defineTool } from "@pivot/agent-kit";
import { shellEnv } from "./shell-env.ts";

export { shellEnv } from "./shell-env.ts";
export type { ShellEnvConfig } from "./shell-env.ts";

export const bashSettings = obj({
  extraEnv: opt(arr(str({ minLength: 1 }), { description: "Process environment keys passed to shells beyond PATH, HOME, LANG and TMPDIR." })),
});
export type BashSettings = Static<typeof bashSettings>;

export const pivotExtension = defineTool<BashSettings>({
  name: "bash",
  scope: "executor",
  settingsSchema: bashSettings,
  create(settings, services) {
    return createBashTool({
      prepare(execution) {
        execution.inheritEnv = false;
        execution.env = shellEnv(process.env, { agentHome: services.agentHome, ...(settings.extraEnv === undefined ? {} : { extraEnv: settings.extraEnv }) });
      },
    });
  },
});
