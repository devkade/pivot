import type { AssistantMessage } from "@earendil-works/pi-ai";
import { call, parseReport, parseTrigger, say, type Msg } from "../kit.ts";

export const SOURCE = { plugin: "discord", instance: "e2e" } as const;

export const WRITE_ASK = /^Write (\S+) containing (\S+)/;
export const askFor = (file: string, content: string): string => `Write ${file} containing ${content} and tell me when done.`;
export const resultFor = (file: string): string => `${file} written`;
export const faultReplyFor = (ticketId: string): string => `fault noted for ${ticketId}`;
export const NOTE_ONE = "first note: nothing to do";
export const NOTE_TWO = "second note: nothing to do";

export const HELLO = { file: "hello.txt", content: "hi" } as const;
export const WORLD = { file: "world.txt", content: "yo" } as const;

// The core's fault note format (packages/core/src/messages.ts).
export function parseFault(text: string): { ticketId: string; thread: string } | undefined {
  const match = /^\[fault ticket (\S+)\] reply in thread (\S+)/.exec(text);
  return match ? { ticketId: match[1]!, thread: match[2]! } : undefined;
}

export type Play = "asks" | "gateway-drop" | "receive-fails-once" | "abort-then-kill" | "abort-held";
export type Quiescence = "tickets" | "notes" | "aborted" | "settled" | "mixed";

// S3: five asks, five files.
export const FIVE = [
  { file: "a.txt", content: "aa" },
  { file: "b.txt", content: "bb" },
  { file: "c.txt", content: "cc" },
  { file: "d.txt", content: "dd" },
  { file: "e.txt", content: "ee" },
] as const;

export interface Scenario {
  // Person messages the child posts in the run phase, in order.
  readonly asks: readonly string[];
  readonly play: Play;
  readonly quiescence: Quiescence;
  // The Executor ends its first run without a Report and reports after the nudge.
  readonly nudge?: boolean;
  // The Executor model does no work; the executor plugin calls core.report itself right after start.
  readonly pluginReports?: boolean;
  // Every Executor model call hangs, so the Ticket stays open until the process is killed.
  readonly holdExec?: boolean;
  // The first receive fails once (CP-D3).
  readonly receiveFailsOnce?: boolean;
  // Run phase only: the Executor whose brief names this file hangs at its first model call, and every other Executor
  // waits at its first call until the held one was called (with play abort-held, for good), so both Tickets are open
  // and mid-run together.
  readonly holdFor?: string;
}

const HELLO_ASK = askFor(HELLO.file, HELLO.content);

export const SCENARIOS: Readonly<Record<string, Scenario>> = {
  single: { asks: [HELLO_ASK], play: "asks", quiescence: "tickets" },
  nudge: { asks: [HELLO_ASK], play: "asks", quiescence: "tickets", nudge: true },
  "plugin-report": { asks: [HELLO_ASK], play: "asks", quiescence: "tickets", pluginReports: true },
  gated: { asks: [HELLO_ASK], play: "abort-then-kill", quiescence: "aborted", holdExec: true },
  "gateway-drop": { asks: [HELLO_ASK], play: "gateway-drop", quiescence: "tickets" },
  "receive-fails-once": { asks: [NOTE_ONE, NOTE_TWO], play: "receive-fails-once", quiescence: "notes", receiveFailsOnce: true },
  "restart-limit": { asks: [HELLO_ASK], play: "asks", quiescence: "settled" },
  two: { asks: [HELLO_ASK, askFor(WORLD.file, WORLD.content)], play: "asks", quiescence: "tickets" },
  "two-hold-world": { asks: [HELLO_ASK, askFor(WORLD.file, WORLD.content)], play: "asks", quiescence: "tickets", holdFor: WORLD.file },
  five: { asks: FIVE.map((a) => askFor(a.file, a.content)), play: "asks", quiescence: "tickets" },
  "two-abort": { asks: [HELLO_ASK, askFor(WORLD.file, WORLD.content)], play: "abort-held", quiescence: "mixed", holdFor: WORLD.file },
};

// The Main Session: hands work over, relays Reports and fault notes with reply, notes everything else.
export function mainRouter(messages: readonly Msg[]): AssistantMessage {
  const last = messages.at(-1)!;
  const report = parseReport(last.text);
  if (report) return call("reply", { threadKey: report.thread, text: report.body });
  const fault = parseFault(last.text);
  if (fault) return call("reply", { threadKey: fault.thread, text: faultReplyFor(fault.ticketId) });
  const trigger = last.role === "user" ? parseTrigger(last.text) : undefined;
  if (!trigger) return say("ok");
  const ask = trigger.body.split("\n").find((line) => WRITE_ASK.test(line));
  if (ask) return call("create_ticket", { triggerRef: trigger.ref, brief: ask });
  return say("noted");
}

// The Executor model: a fixed sequence of tool calls per brief, decided only from the conversation it is shown, so a
// resumed generation continues the same story in a new process.
export function execRouter(
  scenario: Scenario,
  holdExec: boolean,
  phase: "run" | "recover" = "run",
  onHeld?: () => void,
): (messages: readonly Msg[], signal?: AbortSignal) => AssistantMessage | Promise<AssistantMessage> {
  const hang = (signal?: AbortSignal) =>
    new Promise<never>((_, reject) => {
      const aborted = () => reject(new Error("model call aborted"));
      if (signal?.aborted) aborted();
      else signal?.addEventListener("abort", aborted, { once: true });
    });
  const holdFor = phase === "run" ? scenario.holdFor : undefined;
  let heldCalled!: () => void;
  const held = new Promise<void>((resolve) => {
    heldCalled = resolve;
  });
  return async (messages, signal) => {
    if (holdExec) return hang(signal);
    const brief = messages.find((m) => m.role === "user")?.text ?? "";
    const write = WRITE_ASK.exec(brief);
    if (!write || scenario.pluginReports) return say("nothing to do");
    const [, file, content] = write as unknown as [string, string, string];
    const results = messages.filter((m) => m.role === "toolResult").map((m) => m.text);
    if (holdFor !== undefined && results.length === 0) {
      if (file === holdFor) {
        heldCalled();
        onHeld?.();
        return hang(signal);
      }
      // abort-held kills right after the abort; holding the others too keeps the kill off a half-run tool call.
      if (scenario.play === "abort-held") return hang(signal);
      await held;
    }
    const users = messages.filter((m) => m.role === "user").length;
    if (results.length === 0) return call("bash", { command: `printf ${content} > ${file}` });
    if (results.length === 1) return call("bash", { command: `cat ${file}` });
    if (results.length === 2) {
      if (scenario.nudge && users === 1) return say("done");
      return call("report", { state: "ready", text: resultFor(file), evidence: `cat ${file} printed: ${results[1]}` });
    }
    return say("done");
  };
}
