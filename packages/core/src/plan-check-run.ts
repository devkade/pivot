// The runner a judged criterion executes through: one command, argv as given, its own process group, a time limit and a
// bounded buffer. The stream is decoded per pipe through StringDecoder so a multibyte character split across chunks is not
// lost, and a literal pattern is matched as the stream arrives, never from the truncated preview.

import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";

/** A command's bounded result; `patternHit` is the stream's verdict, never the preview's. */
export type Run = { readonly code: number; readonly output: string; readonly patternHit: boolean } | { readonly error: string; readonly output: string };

// A judged command is bounded: an acceptance check that hangs is not evidence, and the Reporter waits for this.
export const COMMAND_LIMIT_MS = 10 * 60_000;
// What a person reads of a command's output; matching never reads this, the stream does (a verbose build's marker may
// print after the preview is full).
const OUTPUT_PREVIEW_MAX = 2_000;
// A hard cap on buffered output; matching continues on the stream after the preview buffer is full.
const OUTPUT_BUFFER_MAX = 1_000_000;

/**
 * A literal matcher over a stream: it keeps one character less than the pattern from the previous chunk, so a marker
 * split across two writes is still found, and it is independent of the truncated preview.
 */
export function streamMatcher(pattern: string): { push(chunk: string): void; matched(): boolean } {
  let tail = "";
  let hit = false;
  return {
    push(chunk) {
      if (hit) return;
      const window = tail + chunk;
      if (window.includes(pattern)) hit = true;
      tail = pattern.length > 1 ? window.slice(-(pattern.length - 1)) : "";
    },
    matched: () => hit,
  };
}

function preview(text: string): string {
  return text.length <= OUTPUT_PREVIEW_MAX ? text : `${text.slice(0, OUTPUT_PREVIEW_MAX)}…`;
}

// argv as given, no shell: the criterion is a command and its exit code, not a line a shell could reinterpret. The child
// runs in its own process group, so a timeout kills what it spawned too.
export function runCommand(cmd: readonly string[], cwd: string, limitMs: number, pattern: string | undefined): Promise<Run> {
  const { promise, resolve } = Promise.withResolvers<Run>();
  const [program, ...args] = cmd;
  if (program === undefined) {
    resolve({ error: "an empty command", output: "" });
    return promise;
  }
  const child = spawn(program, args, { cwd, shell: false, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
  let output = "";
  let timedOut = false;
  const matcher = pattern === undefined ? undefined : streamMatcher(pattern);
  // A chunk may end in the middle of a multibyte character; each stream decodes through its own decoder and is flushed
  // on close, so a marker's characters are never replaced by a split.
  const stdoutDecoder = new StringDecoder("utf8");
  const stderrDecoder = new StringDecoder("utf8");
  const collect = (text: string): void => {
    matcher?.push(text);
    if (output.length < OUTPUT_BUFFER_MAX) output += text.slice(0, OUTPUT_BUFFER_MAX - output.length);
  };
  const killGroup = (): void => {
    try {
      if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
      else child.kill("SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  };
  const timer = setTimeout(() => {
    timedOut = true;
    killGroup();
  }, limitMs);
  child.stdout.on("data", (chunk: Buffer) => collect(stdoutDecoder.write(chunk)));
  child.stderr.on("data", (chunk: Buffer) => collect(stderrDecoder.write(chunk)));
  child.once("error", (error) => {
    clearTimeout(timer);
    resolve({ error: error.message, output: preview(output) });
  });
  child.once("close", (code, signal) => {
    clearTimeout(timer);
    collect(stdoutDecoder.end());
    collect(stderrDecoder.end());
    if (timedOut) resolve({ error: `timed out after ${limitMs}ms`, output: preview(output) });
    else if (signal !== null) resolve({ error: `killed by ${signal}`, output: preview(output) });
    else resolve({ code: code ?? 1, output: preview(output), patternHit: matcher?.matched() ?? false });
  });
  return promise;
}
