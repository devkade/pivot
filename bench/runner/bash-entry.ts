// The bench's `bash` entry: a command whose working directory is an item's own directory runs in that item's container
// through the bridge (`bench/bundle/bridge/bx`), and everything else runs where it is.
//
// An Executor's conversation has `<workRoot>/<ticketId>` as its cwd. The runner links that to the item's directory, which
// the bundle mounts at `/work/<item>` in `main` and in the item's container; so the realpath of a cwd is the item's path,
// and the first path segment names the service the command belongs to. Main's cwd is the agent home, so a command Main
// runs (an `answered` item) is never rewritten.
//
// Configured in place of the default entry:
//   "tool-bash": {"package": "/opt/bench/runner/bash-entry.ts", "settings": {"root": "/work"}}
//
// The seam this cannot close on its own: `bx` returns when the command file's `.rc` appears, so a command that outlives
// the tool's timeout keeps running in the item container after the tool has stopped waiting, and its output is lost.
import { realpathSync } from "node:fs";
import { posix } from "node:path";
import { defineExtension, type Extension, type ToolRegistration } from "@earendil-works/pi-durable";
import { createBashTool, type BashExecution } from "@earendil-works/pi-durable/tools";
import { int, obj, opt, str, oneOf, type Static } from "@earendil-works/pi-schema";
import { shellEnv } from "../../extensions/coding-tools/src/index.ts";
import { definePivotExtensionDefinition, type AgentAPI } from "@pivot/extension-api";

export const DEFAULT_WORK_ROOT = "/work";

// The item a directory belongs to, or undefined when it is outside the shared root.
export function itemOf(cwd: string, root: string = DEFAULT_WORK_ROOT): string | undefined {
  const inside = posix.relative(posix.resolve(root), posix.resolve(cwd));
  if (inside === "" || inside.startsWith("..") || posix.isAbsolute(inside)) return undefined;
  // `/work` itself is the volume, not an item; anything below `/work/<item>` still belongs to that item.
  return inside.split("/")[0];
}

// The command as `bx` should send it. The script travels base64-encoded inside one quoted argument: `bx` writes its
// arguments to a file joined by spaces, and the item container runs that file with bash, so quoting around the script
// would be eaten before it got there. `cd` is the remote half of the cwd, because only `/work/<item>...` is guaranteed
// to name the same directory in both containers.
export function bridgeCommand(cwd: string, command: string, root: string = DEFAULT_WORK_ROOT): string | undefined {
  const item = itemOf(cwd, root);
  if (item === undefined) return undefined;
  const script = `cd -- '${cwd.replaceAll("'", "'\\''")}' && {\n${command}\n}\n`;
  const encoded = Buffer.from(script, "utf8").toString("base64");
  return `bx ${item} "$(printf %s '${encoded}' | base64 -d)"`;
}

// The bench's bridge returns when the command file's `.rc` appears, so a command with no deadline can hang a trial for
// ever; this default is the one the bench's runs were started with. A call may ask for up to MAX_TIMEOUT_SECONDS.
export const BENCH_TIMEOUT_SECONDS = 600;
export const BENCH_MAX_TIMEOUT_SECONDS = 3600;

export const bashEntrySettings = obj({
  root: opt(str({ minLength: 1, description: "Where the bundle mounts each item's shared directory. Default /work." })),
  scope: opt(oneOf(["main", "executor", "both"] as const, { description: "Which role gets the tool. Default both." })),
  executorCommandSeconds: opt(
    int({ minimum: 0, description: `Seconds one command may take when the call names no timeout; a call may ask for up to ${BENCH_MAX_TIMEOUT_SECONDS}. 0: no default and no cap. Default ${BENCH_TIMEOUT_SECONDS}.` }),
  ),
});
export type BashEntrySettings = Static<typeof bashEntrySettings>;

function bridgedBash(settings: BashEntrySettings, agentHome: string): Extension {
  return defineExtension({
    name: "pivot.bench.bash",
    tools: [
      withDefaultTimeout(
        createBashTool({
          prepare(execution: BashExecution) {
            execution.inheritEnv = false;
            execution.env = shellEnv(process.env, { agentHome });
            let cwd = execution.cwd;
            try {
              cwd = realpathSync.native(cwd);
            } catch {
              // A cwd that does not exist yet stays as given; the local shell reports it.
            }
            const rewritten = bridgeCommand(cwd, execution.command, settings.root ?? DEFAULT_WORK_ROOT);
            if (rewritten === undefined) return;
            execution.cwd = cwd;
            execution.command = rewritten;
          },
        }),
        settings.executorCommandSeconds ?? BENCH_TIMEOUT_SECONDS,
      ),
    ],
  });
}

// A command's deadline: the call's own, capped, or this entry's default when it names none (as Pivot's own runner sets a
// deadline for both roles). No read-only guard: one behaviour for Main and an Executor (AGENTS.md), and this entry is the
// bench's only bash. A timed-out command is only abandoned by `bx`: it keeps running in the item container (the seam
// named at the top).
function withDefaultTimeout(tool: ToolRegistration, seconds: number): ToolRegistration {
  if (seconds <= 0) return tool;
  const capped = Math.min(seconds, BENCH_MAX_TIMEOUT_SECONDS);
  return {
    ...tool,
    async execute(args, api, context) {
      const given = args as { readonly timeout?: unknown };
      const timeout = typeof given.timeout === "number" ? Math.min(given.timeout, BENCH_MAX_TIMEOUT_SECONDS) : capped;
      return tool.execute({ ...given, timeout } as never, api, context);
    },
  };
}

export const pivotExtension = definePivotExtensionDefinition<BashEntrySettings>({
  settingsSchema: bashEntrySettings,
  create(settings, services) {
    const agent: AgentAPI = {
      kind: "agent",
      scope: settings.scope ?? "both",
      durable: bridgedBash(settings, services.agentHome),
    };
    return { agent };
  },
});
