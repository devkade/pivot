import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// The fixed set the codemode A/B runs: four small file-and-shell Tickets whose result a program can check, so "completed"
// never depends on the model's own opinion. Each verifier runs after the Ticket finishes, in the Ticket's work directory.
export interface TicketSpec {
  readonly id: string;
  // `short`: two or three tool calls. `long`: tens of calls, where a script can save most of the round trips.
  readonly set: "short" | "long";
  readonly brief: string;
  // Files the Ticket finds already in its work directory, written before the Executor starts.
  readonly seed?: (workDir: string) => void;
  readonly verify: (workDir: string) => boolean;
}

const read = (workDir: string, name: string): string => (existsSync(join(workDir, name)) ? readFileSync(join(workDir, name), "utf8") : "");

export const TICKETS: readonly TicketSpec[] = [
  {
    id: "numbers",
    set: "short",
    brief: "Create numbers.txt in your working directory containing the integers 1 to 100, one per line. Check the line count before you report.",
    verify: (workDir) => {
      const lines = read(workDir, "numbers.txt").trim().split("\n");
      return lines.length === 100 && lines[0] === "1" && lines[99] === "100";
    },
  },
  {
    id: "greet",
    set: "short",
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
    set: "short",
    brief:
      "Create a.txt, b.txt and c.txt in your working directory, each containing its own file name. Then run one command that prints the three names in sorted order, and check the output.",
    verify: (workDir) => ["a.txt", "b.txt", "c.txt"].every((name) => read(workDir, name).trim() === name),
  },
  {
    id: "csv",
    set: "short",
    brief:
      "Create data.csv in your working directory with the header line `name,score` and three data rows. Count the data rows without the header in a shell command and write the count to count.txt.",
    verify: (workDir) => {
      const csv = read(workDir, "data.csv").trim().split("\n");
      return csv.length === 4 && csv[0] === "name,score" && read(workDir, "count.txt").trim() === "3";
    },
  },
];

// The long set: the shape the short A/B could not test, one Ticket with tens of tool calls in it. The files are already in
// the Ticket's work directory, so every call is real work and nothing is setup.
const SWEEP_FILES = 12;
const SEARCH_FILES = 30;

export const LONG_TICKETS: readonly TicketSpec[] = [
  {
    id: "sweep",
    set: "long",
    brief:
      `The directory in/ holds ${SWEEP_FILES} files, each containing one integer. For every file, read it and write out/<same file name> containing that number doubled. Then check that out/ holds as many files as in/.`,
    seed: (workDir) => {
      mkdirSync(join(workDir, "in"), { recursive: true });
      for (let i = 1; i <= SWEEP_FILES; i += 1) writeFileSync(join(workDir, "in", `${String(i).padStart(2, "0")}.txt`), `${i}\n`);
    },
    verify: (workDir) => {
      const out = join(workDir, "out");
      if (!existsSync(out)) return false;
      const names = readdirSync(out).sort();
      if (names.length !== SWEEP_FILES) return false;
      return names.every((name, index) => readFileSync(join(out, name), "utf8").trim() === String((index + 1) * 2));
    },
  },
  {
    id: "search",
    set: "long",
    brief:
      `The directory notes/ holds ${SEARCH_FILES} files. Exactly one of them contains the word NEEDLE. Find that file and write its path, as a command prints it, to found.txt.`,
    seed: (workDir) => {
      mkdirSync(join(workDir, "notes"), { recursive: true });
      for (let i = 1; i <= SEARCH_FILES; i += 1) {
        const name = `notes/${String(i).padStart(2, "0")}.txt`;
        const line = i === 17 ? `topic ${i}\nthis one carries the NEEDLE\ntopic end` : `topic ${i}\nfiller line one\nfiller line two`;
        writeFileSync(join(workDir, name), `${line}\n`);
      }
    },
    verify: (workDir) => {
      const found = existsSync(join(workDir, "found.txt")) ? readFileSync(join(workDir, "found.txt"), "utf8").trim() : "";
      return found.includes("notes/17.txt");
    },
  },
];
