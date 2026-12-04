// A default timeout for every shell command, which a call can raise (#322). On 2026-12-04 an Executor's `grep -r` over
// every Ticket directory ran for over 36 minutes and held its Ticket. A test run or a check goes through the machine's
// slot (machine-slot.ts), which starts the clock once it has the slot, so a run that waited in line keeps its whole time.
import type { ToolRegistration } from "@earendil-works/pi-durable";
import { inSlot, isHeavy } from "./machine-slot.ts";

type ShellArgs = { readonly command: string; readonly timeout?: number };

/**
 * Wraps Durable's `bash`. `seconds` is the timeout of a call that sets none; undefined keeps calls without one unlimited
 * and the description as it was. A heavy command runs in the machine's slot, which owns its timeout: Durable's own clock
 * would also count the wait for the slot.
 */
export function limitCommands(tool: ToolRegistration, seconds: number | undefined): ToolRegistration {
  const told =
    seconds === undefined
      ? ""
      : ` A command without a timeout stops after ${seconds} s; pass a larger timeout when it needs longer. A test run or a check waits for the machine's one test slot first, and that wait does not count.`;
  return {
    ...tool,
    description: `${tool.description}${told}`,
    async execute(args, api, context) {
      const call = args as ShellArgs;
      const timeout = call.timeout ?? seconds;
      if (isHeavy(call.command)) {
        const { timeout: _counted, ...rest } = call;
        return tool.execute({ ...rest, command: inSlot(call.command, timeout) }, api, context);
      }
      try {
        return await tool.execute({ ...call, timeout }, api, context);
      } catch (error) {
        if (call.timeout === undefined && error instanceof Error && /timed out/.test(error.message)) {
          throw new Error(`${error.message}, the default for a call without a timeout. Pass a larger timeout if the command needs longer; search with rg, not grep -r or find over a large tree.`);
        }
        throw error;
      }
    },
  };
}
