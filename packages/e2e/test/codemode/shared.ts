import { entryId } from "@pivot/extension-api";

export const SOURCE = { entry: entryId("console") };
export const TRIGGER_ID = "m1";
export const RESULT_TEXT = "the script finished";

// Three nested calls with a kill between the second and the third: the second writes its line, arms the kill once (a
// file in the Ticket's work directory, so a replay does not kill the recovering process too — and so a replayed script
// naming a since-reused pid cannot kill anything either), and kills the host.
// The third would write `3`, but it never runs: after Recovery the interrupted second call comes back as an error that
// says it may have partially run, the script throws there (codemode.kill.test.ts asserts calls == ["1", "2"]).
// The kill names the host's own pid, not `$PPID`: an Executor's `bash` runs under the job's detached collector
// (shell-runner.ts), so `$PPID` there is the collector. Killing the collector leaves the host alive, which exits 0 at
// quiescence and fails CM1's `signal === "SIGKILL"` assertion.
export function script(hostPid: number): string {
  return [
    "await tools.bash({ command: 'echo 1 >> calls.txt' });",
    `await tools.bash({ command: 'echo 2 >> calls.txt; if [ ! -f killed ]; then touch killed; kill -9 ${hostPid}; fi' });`,
    "await tools.bash({ command: 'echo 3 >> calls.txt' });",
    "return 'the script finished';",
  ].join("\n");
}
