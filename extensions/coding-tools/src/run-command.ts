// What a Pivot shell command leaves behind ends with it. Durable's bash starts each command as the leader of a process
// group of its own and kills that group on an abort or a timeout, but a command that ends on its own leaves its
// background processes running (`cmd &`, a test runner's stray child), and a Pivot process killed outright stops
// nothing. On the dev host one such test process ran on, reparented to init.
//
// So the shell Durable starts runs this script instead of the command. The command runs in a process group of its own
// (`set -m`), which the script can signal without signalling itself:
// - when the command ends, the rest of its group gets SIGTERM, then SIGKILL after a second;
// - a watcher in a third group kills the command's group when this shell dies (Durable's abort or timeout kills only
//   this shell's group) or when the Pivot process that started it dies (a restart, a crash).
// Bash, not a Node runner: a Node process per call cost 0.5–2 s on a loaded host, bash a few milliseconds.

export const RUN_COMMAND_ENV = "PIVOT_RUN_COMMAND";

export const RUN_COMMAND_SCRIPT = `
pivot=$PPID
command=$${RUN_COMMAND_ENV}
unset ${RUN_COMMAND_ENV}
set -m
"$BASH" -c "$command" &
group=$!
( while kill -0 $$ 2>/dev/null && kill -0 "$pivot" 2>/dev/null && kill -0 -"$group" 2>/dev/null; do sleep 1; done
  kill -KILL -"$group" 2>/dev/null ) >/dev/null 2>&1 &
watcher=$!
set +m
wait "$group"
code=$?
if kill -TERM -"$group" 2>/dev/null; then
  for _ in 1 2 3 4 5 6 7 8 9 10; do kill -0 -"$group" 2>/dev/null || break; sleep 0.1; done
  kill -KILL -"$group" 2>/dev/null
fi
kill -KILL -"$watcher" 2>/dev/null
exit "$code"
`;

/** The shell text that runs `command` under the script above, with the variables to add to its environment. */
export function throughRunner(command: string): { readonly command: string; readonly env: Record<string, string> } {
  return { command: RUN_COMMAND_SCRIPT, env: { [RUN_COMMAND_ENV]: command } };
}
