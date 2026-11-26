// allow-comment: the two guards are wrappers, so a deployment that turns one off keeps the plain tool byte for byte,
// which is why they stay out of the tools themselves.
import type { ToolExecutionResult, ToolRegistration } from "@earendil-works/pi-durable";
import { agentRole } from "@pivot/extension-api";

export const MAIN_READ_ONLY_REFUSAL =
  "Refused: Main only inspects. Read-only commands such as ls, cat, grep, find, git status, git log, git diff and git show are allowed here. Building, testing, installing, running or changing files is a ticket's work: call create_ticket with the person's request.";

// allow-comment: Durable's bash is not exported, so its ceiling for a timeout is repeated here for the message
const MAX_TIMEOUT_SECONDS = Math.floor(2_147_483_647 / 1000);

// allow-comment: a timeout has no type of its own here; its message is the only thing that names it
const TIMEOUT = /^Command timed out after [\d.]+ seconds$/;

// allow-comment: a timeout must not look like a failure of the work, and the text is the only place that is decided
export function withCommandTimeout(tool: ToolRegistration, seconds: number): ToolRegistration {
  if (!(seconds > 0)) return tool;
  return {
    ...tool,
    async execute(args, api, context) {
      // allow-comment: the default is for Executors; Main's commands have their own runner limit (mainCommandSeconds)
      if (agentRole(await api.agent(context)) === "main") return tool.execute(args, api, context);
      // allow-comment: a wrapper over any tool knows only that its arguments are a plain object
      const call = args as { readonly timeout?: number };
      const asked = call.timeout;
      const timeout = asked ?? seconds;
      try {
        return await tool.execute({ ...(args as object), timeout }, api, context);
      } catch (error) {
        if (!(error instanceof Error && TIMEOUT.test(error.message))) throw error;
        const kept = api.retainedOutput();
        const stopped = asked === undefined ? "the default time limit for a shell command here" : "the timeout this call asked for";
        const text =
          `${kept.text === "" ? "" : `${kept.text}\n`}Stopped after ${timeout} s: ${stopped}. A job that needs longer belongs in the background: ` +
          `start it with its output written to a file and check that file later, or pass a larger timeout, up to ${MAX_TIMEOUT_SECONDS} s.`;
        return {
          output: [{ type: "text", text }],
          structuredOutput: { output: kept.text, truncated: kept.truncated, exitCode: -1 },
          isError: true,
        };
      }
    },
  };
}

export function mainReadOnly(tool: ToolRegistration): ToolRegistration {
  if (tool.name !== "bash" && tool.name !== "write" && tool.name !== "edit") return tool;
  return {
    ...tool,
    async execute(args, api, context) {
      if (agentRole(await api.agent(context)) !== "main") return tool.execute(args, api, context);
      const command = (args as { readonly command?: string }).command ?? "";
      return tool.name === "bash" && isReadOnlyCommand(command) ? tool.execute(args, api, context) : refusal(tool.name === "bash");
    },
  };
}

function refusal(bash: boolean): ToolExecutionResult {
  const output = [{ type: "text" as const, text: MAIN_READ_ONLY_REFUSAL }];
  // allow-comment: `bash` declares a structured result, so its error keeps the shape; `write` and `edit` declare none
  return bash ? { output, structuredOutput: { output: "", truncated: false, exitCode: -1 }, isError: true } : { output, isError: true };
}

// allow-comment: the list is deliberately short, and everything outside it is a refusal rather than a guess
const READ_ONLY_COMMANDS = new Set([
  "ls", "cat", "head", "tail", "wc", "grep", "egrep", "fgrep", "rg", "find", "stat", "file", "du", "df", "pwd", "echo",
  "printf", "which", "type", "date", "whoami", "id", "uname", "tree", "sort", "uniq", "cut", "tr", "nl",
  "diff", "cmp", "basename", "dirname", "realpath", "readlink", "jq", "sed", "true", "test", "git", "cd",
]);

const GIT_READ_ONLY_SUBCOMMANDS = new Set([
  "status", "log", "diff", "show", "ls-files", "ls-tree", "rev-parse", "blame", "grep", "describe", "shortlog",
  "cat-file", "branch", "remote",
]);

const GIT_BRANCH_LIST_FLAGS = new Set([
  "-a", "-r", "-v", "-vv", "-av", "-va", "--all", "--remotes", "--list", "--show-current", "--verbose", "--no-color",
  "--color=never",
]);

const GIT_REMOTE_LIST_FLAGS = new Set(["-v", "--verbose"]);

const FIND_WRITERS = ["-exec", "-execdir", "-ok", "-okdir", "-delete", "-fls"];

// allow-comment: an allowlisted command can still write a file or run a program through one of its own flags; these are refused
const WRITE_FLAGS: Readonly<Record<string, readonly string[]>> = {
  date: ["-s", "--set"],
  file: ["-C", "--compile"],
  rg: ["--pre", "--hostname-bin"],
  sort: ["-o", "--output", "-T", "--temporary-directory", "--compress-program"],
  tree: ["-o", "-R"],
};

// allow-comment: a leading assignment can hand a command a program to run (GIT_EXTERNAL_DIFF, PAGER, LD_PRELOAD), so none passes
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

// allow-comment: commands whose flags this file checks; a glob among their arguments could expand to one of those flags
const FLAG_CHECKED = new Set(["find", "sed", "git", "uniq", "date", ...Object.keys(WRITE_FLAGS)]);

export function isReadOnlyCommand(command: string): boolean {
  const segments = segmentsOf(command);
  if (segments === undefined) return false;
  let commands = 0;
  for (const { words, globbed } of segments) {
    const name = words[0];
    if (name === undefined) continue;
    if (ASSIGNMENT.test(name)) return false;
    if (name === "cd") {
      commands += 1;
      continue;
    }
    if (!READ_ONLY_COMMANDS.has(name) || (globbed && FLAG_CHECKED.has(name)) || !readsOnly(name, words.slice(1))) return false;
    commands += 1;
  }
  return commands > 0;
}

// allow-comment: getopt_long takes any unique prefix of a long option, so `--outp` is `--output`
function namesFlag(arg: string, flags: readonly string[]): boolean {
  const name = arg.split("=")[0]!;
  return flags.some(
    (flag) => name === flag || (flag.startsWith("--") && name.startsWith("--") && name.length >= 3 && flag.startsWith(name)) || (flag.length === 2 && !arg.startsWith("--") && arg.startsWith("-") && arg.slice(1).includes(flag.slice(1))),
  );
}

function readsOnly(name: string, args: readonly string[]): boolean {
  if (name === "find") return !args.some((arg) => FIND_WRITERS.includes(arg) || arg.startsWith("-fprint"));
  if (name === "sed") return sedOnlyPrints(args);
  if (name === "git") return gitReads(args);
  if (name === "uniq") return args.filter((arg) => !arg.startsWith("-")).length < 2;
  // allow-comment: BSD date sets the clock from a positional argument; only a `+format` one only prints
  if (name === "date" && args.some((arg) => !arg.startsWith("-") && !arg.startsWith("+"))) return false;
  return !args.some((arg) => writesThroughFlag(name, arg));
}

// allow-comment: sed's own `w`, `W`, `r`, `e` and `s///w` write files or run commands, so only line-range prints pass
const SED_PRINT = /^(?:(?:\d+|\$)(?:,(?:\d+|\$|\+\d+))?)?p$|^\d+q$/;
const SED_FLAGS = new Set(["-n", "-E", "-r", "--quiet", "--silent", "--regexp-extended"]);

function sedOnlyPrints(args: readonly string[]): boolean {
  const scripts: string[] = [];
  const explicit = args.some((arg) => arg === "-e" || arg === "--expression" || arg.startsWith("--expression="));
  let files = 0;
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at]!;
    if (arg === "-e" || arg === "--expression") {
      const script = args[at + 1];
      if (script === undefined) return false;
      scripts.push(script);
      at += 1;
    } else if (arg.startsWith("--expression=")) scripts.push(arg.slice("--expression=".length));
    else if (arg.startsWith("-")) {
      if (!SED_FLAGS.has(arg) && !/^-[nEr]+$/.test(arg)) return false;
    } else if (!explicit && scripts.length === 0 && files === 0) scripts.push(arg);
    else files += 1;
  }
  return scripts.length > 0 && scripts.every((script) => script.split(";").every((part) => SED_PRINT.test(part.trim())));
}

function gitReads(args: readonly string[]): boolean {
  const words = args[0] === "--no-pager" ? args.slice(1) : args;
  const subcommand = words[0];
  if (subcommand === undefined || !GIT_READ_ONLY_SUBCOMMANDS.has(subcommand)) return false;
  const rest = words.slice(1);
  if (subcommand === "branch") return rest.every((arg) => GIT_BRANCH_LIST_FLAGS.has(arg));
  if (subcommand === "remote") return rest.every((arg) => GIT_REMOTE_LIST_FLAGS.has(arg));
  return !rest.some((arg) => arg === "-O" || namesFlag(arg, GIT_REFUSED_FLAGS));
}

function writesThroughFlag(name: string, arg: string): boolean {
  const flags = WRITE_FLAGS[name];
  return flags !== undefined && arg.startsWith("-") && namesFlag(arg, flags);
}

// allow-comment: these write a file or run a program set in the repository's configuration (external diff, textconv, filters)
const GIT_REFUSED_FLAGS = ["--output", "--open-files-in-pager", "--ext-diff", "--textconv", "--filters"];

function segmentsOf(command: string): readonly { readonly words: readonly string[]; readonly globbed: boolean }[] | undefined {
  const segments: { words: string[]; globbed: boolean }[] = [];
  let globbed = false;
  let words: string[] = [];
  let word = "";
  let inWord = false;
  const endWord = (): void => {
    if (inWord) words.push(word);
    word = "";
    inWord = false;
  };
  const endSegment = (): void => {
    endWord();
    if (words.length > 0) segments.push({ words, globbed });
    words = [];
    globbed = false;
  };
  let quote: '"' | "'" | undefined;
  let at = 0;
  while (at < command.length) {
    const char = command[at] ?? "";
    const next = command[at + 1];
    if (quote === "'") {
      if (char === "'") quote = undefined;
      else word += char;
      at += 1;
      continue;
    }
    if (quote === '"') {
      if (char === '"') {
        quote = undefined;
        at += 1;
        continue;
      }
      if (char === "\\" && next !== undefined) {
        word += next;
        at += 2;
        continue;
      }
      if (expands(command, at, true)) return undefined;
      word += char;
      at += 1;
      continue;
    }
    if (char === "\\") {
      if (next === undefined) return undefined;
      word += next;
      inWord = true;
      at += 2;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      inWord = true;
      at += 1;
      continue;
    }
    if (expands(command, at, false)) return undefined;
    if (char === "*" || char === "?" || char === "[") globbed = true;
    if (char === ">") {
      // allow-comment: `2>&1` and `>&-` move a descriptor and write nothing, and a bare number before `>` names one
      if (inWord) {
        if (/^[0-9]+$/.test(word)) {
          word = "";
          inWord = false;
        } else endWord();
      }
      if (next === "&") {
        const target = command[at + 2];
        if (target === undefined || !/[0-9-]/.test(target)) return undefined;
        at += 3;
        continue;
      }
      const afterOperator = redirectEnd(command, next === ">" || next === "|" ? at + 2 : at + 1);
      if (afterOperator === undefined) return undefined;
      at = afterOperator;
      continue;
    }
    if (char === "&") {
      if (next === "&") {
        endSegment();
        at += 2;
        continue;
      }
      if (next === ">") {
        endWord();
        const afterOperator = redirectEnd(command, command[at + 2] === ">" ? at + 3 : at + 2);
        if (afterOperator === undefined) return undefined;
        at = afterOperator;
        continue;
      }
      return undefined;
    }
    if (char === "|") {
      endSegment();
      at += next === "|" || next === "&" ? 2 : 1;
      continue;
    }
    if (char === ";" || char === "\n") {
      endSegment();
      at += 1;
      continue;
    }
    if (char === " " || char === "\t" || char === "\r") {
      endWord();
      at += 1;
      continue;
    }
    word += char;
    inWord = true;
    at += 1;
  }
  if (quote !== undefined) return undefined;
  endSegment();
  return segments;
}

// allow-comment: bash rewrites `$...`, backticks, `{a,b}` and process substitution before the command runs, so the text checked here would not be what runs
function expands(command: string, at: number, quoted: boolean): boolean {
  const char = command[at];
  const next = command[at + 1];
  if (char === "`" || char === "$") return true;
  if (quoted) return false;
  return char === "{" || ((char === "<" || char === ">") && next === "(");
}

function redirectEnd(command: string, from: number): number | undefined {
  let at = from;
  while (command[at] === " " || command[at] === "\t") at += 1;
  const target = "/dev/null";
  if (!command.startsWith(target, at)) return undefined;
  const after = command[at + target.length];
  if (after === undefined || " \t\r\n;|&)".includes(after)) return at + target.length;
  return undefined;
}
