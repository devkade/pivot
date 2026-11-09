import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// The fixed set the codemode A/B runs: four small file-and-shell Tickets whose result a program can check, so "completed"
// never depends on the model's own opinion. Each verifier runs after the Ticket finishes, in the Ticket's work directory.
export interface TicketSpec {
  readonly id: string;
  readonly brief: string;
  readonly verify: (workDir: string) => boolean;
}

const read = (workDir: string, name: string): string => (existsSync(join(workDir, name)) ? readFileSync(join(workDir, name), "utf8") : "");

export const TICKETS: readonly TicketSpec[] = [
  {
    id: "numbers",
    brief: "Create numbers.txt in your working directory containing the integers 1 to 100, one per line. Check the line count before you report.",
    verify: (workDir) => {
      const lines = read(workDir, "numbers.txt").trim().split("\n");
      return lines.length === 100 && lines[0] === "1" && lines[99] === "100";
    },
  },
  {
    id: "greet",
    brief:
      "Create greet.sh in your working directory that prints `hello, <name>` for the name given as its first argument, make it executable, and check it by running it with the argument world.",
    verify: (workDir) => {
      if (!existsSync(join(workDir, "greet.sh"))) return false;
      try {
        return execFileSync("bash", ["greet.sh", "world"], { cwd: workDir, encoding: "utf8" }).trim() === "hello, world";
      } catch {
        return false;
      }
    },
  },
  {
    id: "trio",
    brief:
      "Create a.txt, b.txt and c.txt in your working directory, each containing its own file name. Then run one command that prints the three names in sorted order, and check the output.",
    verify: (workDir) => ["a.txt", "b.txt", "c.txt"].every((name) => read(workDir, name).trim() === name),
  },
  {
    id: "csv",
    brief:
      "Create data.csv in your working directory with the header line `name,score` and three data rows. Count the data rows without the header in a shell command and write the count to count.txt.",
    verify: (workDir) => {
      const csv = read(workDir, "data.csv").trim().split("\n");
      return csv.length === 4 && csv[0] === "name,score" && read(workDir, "count.txt").trim() === "3";
    },
  },
];
