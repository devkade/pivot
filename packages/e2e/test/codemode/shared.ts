import { entryId } from "@pivot/extension-api";

export const SOURCE = { entry: entryId("console") };
export const TRIGGER_ID = "m1";
export const RESULT_TEXT = "the script finished";

// Three nested calls with a kill between the second and the third: the second writes its line, arms the kill once (a
// file in the Ticket's work directory, so a replay does not kill the recovering process too), and kills the host.
// The third would write `3`, but it never runs: after Recovery the interrupted second call comes back as an error that
// says it may have partially run, the script throws there (codemode.kill.test.ts asserts calls == ["1", "2"]).
export const SCRIPT = [
  "await tools.bash({ command: 'echo 1 >> calls.txt' });",
  "await tools.bash({ command: 'echo 2 >> calls.txt; if [ ! -f killed ]; then touch killed; kill -9 $PPID; fi' });",
  "await tools.bash({ command: 'echo 3 >> calls.txt' });",
  "return 'the script finished';",
].join("\n");
