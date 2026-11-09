import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

// The fixed set the codemode A/B runs: four small file-and-shell Tickets whose result a program can check, so "completed"
// never depends on the model's own opinion. Each verifier runs after the Ticket finishes, in the Ticket's work directory.
export interface TicketSpec {
  readonly id: string;
  // `short`: two or three tool calls. `long`: many shell operations, which one bash loop already batches.
  // `tools`: many calls that must be *tool* calls (edit's exact-match, read's image attachment), where a script can batch
  // and a shell cannot express the same thing.
  readonly set: "short" | "long" | "tools";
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

// The tools set: work a shell can do, but not with the semantics the Ticket needs — `edit` fails unless the match is
// unique, and `read` is the only tool that attaches an image. A script can loop over those calls; bash cannot.

const TYPO_FILES = 12;

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

// A 96x96 RGBA image: one flat colour, or a grey field with a red band across the middle.
function swatch(color: readonly [number, number, number], red: boolean): Buffer {
  const size = 96;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 6;
  const rows: Buffer[] = [];
  for (let y = 0; y < size; y += 1) {
    const row = Buffer.alloc(1 + size * 4);
    for (let x = 0; x < size; x += 1) {
      const band = red && y >= 36 && y < 60;
      const [r, g, b] = band ? ([255, 0, 0] as const) : color;
      row[1 + x * 4] = r;
      row[1 + x * 4 + 1] = g;
      row[1 + x * 4 + 2] = b;
      row[1 + x * 4 + 3] = 255;
    }
    rows.push(row);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(Buffer.concat(rows))),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

const COLORS = [
  { name: "red", rgb: [200, 30, 30] as const, red: true },
  { name: "green", rgb: [30, 160, 60] as const, red: false },
  { name: "blue", rgb: [40, 70, 200] as const, red: false },
  { name: "grey", rgb: [128, 128, 128] as const, red: false },
];

const SHOTS = COLORS.flatMap((color, index) => [0, 1, 2].map((repeat) => ({ color, file: `${String(index * 3 + repeat + 1).padStart(2, "0")}.png` })));

export const TOOLS_TICKETS: readonly TicketSpec[] = [
  {
    id: "edits",
    set: "tools",
    brief:
      `The directory src/ holds ${TYPO_FILES} text files, each with one occurrence of the typo "teh". Fix every file with the edit tool (do not rewrite the files with shell commands) and check that none is left.`,
    seed: (workDir) => {
      mkdirSync(join(workDir, "src"), { recursive: true });
      for (let i = 1; i <= TYPO_FILES; i += 1) {
        const body = [`note ${i}`, "this paragraph holds teh typo once", "and a closing line that must stay"].join("\n");
        writeFileSync(join(workDir, "src", `${String(i).padStart(2, "0")}.txt`), `${body}\n`);
      }
    },
    verify: (workDir) => {
      const src = join(workDir, "src");
      if (!existsSync(src)) return false;
      const names = readdirSync(src).sort();
      if (names.length !== TYPO_FILES) return false;
      return names.every((name) => {
        const text = readFileSync(join(src, name), "utf8");
        return !/\bteh\b/.test(text) && text.includes("the typo once") && text.split("\n").length === 4;
      });
    },
  },
  {
    id: "images",
    set: "tools",
    brief:
      `The directory shots/ holds ${SHOTS.length} PNG images. Look at each one and write one line per image to report.txt: "<file> <colour> <red|no-red>". A colour is red, green, blue or grey; an image is "red" when it contains a red band, whatever its colour field.`,
    seed: (workDir) => {
      mkdirSync(join(workDir, "shots"), { recursive: true });
      for (const shot of SHOTS) writeFileSync(join(workDir, "shots", shot.file), swatch(shot.color.rgb, shot.color.red));
    },
    verify: (workDir) => {
      const path = join(workDir, "report.txt");
      if (!existsSync(path)) return false;
      const lines = readFileSync(path, "utf8").trim().split("\n").map((line) => line.trim());
      if (lines.length !== SHOTS.length) return false;
      return SHOTS.every((shot) => {
        const line = lines.find((candidate) => candidate.startsWith(shot.file));
        if (line === undefined) return false;
        const colour = shot.color.red ? "red" : shot.color.name;
        return line.includes(colour) && line.includes(shot.color.red ? "red" : "no-red");
      });
    },
  },
];
