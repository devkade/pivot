// Stub: runs the command as Durable's bash does today, so the tests below fail on what they check.
export const RUN_COMMAND_ENV = "PIVOT_RUN_COMMAND";

export const RUN_COMMAND_SCRIPT = `exec "$BASH" -c "$${RUN_COMMAND_ENV}"`;

export function throughRunner(command: string): { readonly command: string; readonly env: Record<string, string> } {
  return { command: RUN_COMMAND_SCRIPT, env: { [RUN_COMMAND_ENV]: command } };
}
