import type { AssistantMessage } from "@earendil-works/pi-ai";
import { parseCards } from "../follow/cards.ts";
import { call, parseReport, parseTrigger, say, type Msg } from "../kit.ts";

export const SOURCE = { plugin: "discord", instance: "e2e" } as const;
export const GUILD_ID = "guild-kill";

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

// S4: the person's follow-up in the Ticket thread, the link post in another thread, and the texts Main answers with.
export const FOLLOW_TEXT = `FOLLOW: also write ${WORLD.file} containing ${WORLD.content}`;
export const FOLLOW_ASK = /also write (\S+) containing (\S+)/;
export const linkTextFor = (threadId: string): string =>
  `LINK: https://discord.com/channels/${GUILD_ID}/${threadId} also write ${WORLD.file} containing ${WORLD.content}`;
export const isFollowMessage = (content: string): boolean => content.startsWith("FOLLOW:") || content.startsWith("LINK:");
export const followAckFor = (ticketId: string): string => `following up on ${ticketId}`;
export const explainFor = (ticketId: string): string => `ticket ${ticketId} is stopped and was not reopened`;

export type Play = "asks" | "gateway-drop" | "receive-fails-once" | "abort-then-kill" | "abort-held" | "follow" | "follow-live" | "follow-wait" | "link" | "stopped";
export type Quiescence = "tickets" | "notes" | "aborted" | "settled" | "mixed" | "followed" | "stopped-follow";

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
  // S4: Main follows the candidate cards (deliver, attach, explain) and the Executor model works through every task it is shown.
  readonly follow?: boolean;
  readonly followExec?: boolean;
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
  // S4: RESULT1 is posted, then the person follows up in the Ticket thread (Resume).
  follow: { asks: [HELLO_ASK], play: "follow", quiescence: "followed", follow: true, followExec: true },
  // S4: the first Executor run is held until the follow-up was handed over, so the Ticket is open when it arrives.
  "follow-live": { asks: [HELLO_ASK], play: "follow-live", quiescence: "followed", follow: true, followExec: true },
  // S4: the follow-up arrives while the first period has its result recorded but is held before its seal, so deliver waits.
  "follow-wait": { asks: [HELLO_ASK], play: "follow-wait", quiescence: "followed", follow: true, followExec: true },
  // S4: the child plays only the ask; the test parent posts the follow-up while Pivot is down.
  "follow-down": { asks: [HELLO_ASK], play: "asks", quiescence: "followed", follow: true, followExec: true },
  // S4: a second thread X links the Ticket thread; Main delivers and attaches X.
  link: { asks: [HELLO_ASK], play: "link", quiescence: "followed", follow: true, followExec: true },
  // S4: the Ticket is aborted (Stopped), then the person follows up.
  stopped: { asks: [HELLO_ASK], play: "stopped", quiescence: "stopped-follow", holdExec: true, follow: true },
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

const lastTrigger = (messages: readonly Msg[]) => {
  for (const message of [...messages].reverse()) {
    const trigger = message.role === "user" ? parseTrigger(message.text) : undefined;
    if (trigger) return trigger;
  }
  return undefined;
};

// The Main Session of the S4 scenarios: delivers follow-ups and links to the candidate card, acknowledges once in the
// message's thread, explains a refusal, and answers a Report where the person wrote last. Everything else is S2's Main.
export function followMainRouter(messages: readonly Msg[]): AssistantMessage {
  const last = messages.at(-1)!;
  if (last.role === "toolResult") {
    const done = /^ticket (\S+) (?:delivered|resumed)/.exec(last.text);
    const refused = /^ticket_stopped: .*Ticket (\S+) was stopped/.exec(last.text);
    const trigger = done || refused ? lastTrigger(messages) : undefined;
    if (trigger && done) return call("reply", { threadKey: trigger.thread, text: followAckFor(done[1]!) });
    if (trigger && refused) return call("reply", { threadKey: trigger.thread, text: explainFor(refused[1]!) });
  }
  const report = last.role === "user" ? parseReport(last.text) : undefined;
  if (report) {
    const latest = /latest message from (\S+)/.exec(last.text);
    return call("reply", { threadKey: latest?.[1] ?? report.thread, text: report.body });
  }
  const trigger = last.role === "user" ? parseTrigger(last.text) : undefined;
  const line = trigger?.body.split("\n").find(isFollowMessage);
  if (trigger && line) {
    const cards = parseCards(trigger.body);
    const wantsLink = line.startsWith("LINK:");
    const card = wantsLink
      ? cards.find((c) => c.via.includes("reference") && c.attach === "possible")
      : (cards.find((c) => c.delivery !== "refused") ?? cards[0]);
    if (!card) return say("noted");
    return call("deliver", { triggerRef: trigger.ref, ticketId: card.ticketId, ...(wantsLink ? { attachThread: true } : {}) });
  }
  return mainRouter(messages);
}

export interface ExecGate {
  held(): void;
  readonly released: Promise<void>;
}

// A tool call that a SIGKILL cut off comes back after Recovery as an "interrupted" result. Like a real model, the scripted
// Executor runs that step again, so its story does not depend on which tool call the kill happened to land in.
const INTERRUPTED = /was interrupted and may have partially run/;
function completedResults(messages: readonly Msg[]): string[] {
  return messages.filter((m) => m.role === "toolResult" && !INTERRUPTED.test(m.text)).map((m) => m.text);
}

// The Executor model of the S4 scenarios. Every user turn that asks for a file is a task; tasks run in order, three tool
// results each (write, read back, report), whichever way the follow-up reached the conversation (steered into the run,
// a later run, or the brief of a Resume).
export function followExecRouter(gate?: ExecGate): (messages: readonly Msg[]) => Promise<AssistantMessage> {
  return async (messages) => {
    const tasks = messages
      .filter((m) => m.role === "user")
      .flatMap((m, index) => {
        const found = (index === 0 ? WRITE_ASK : FOLLOW_ASK).exec(m.text);
        return found ? [{ file: found[1]!, content: found[2]! }] : [];
      });
    const results = completedResults(messages);
    if (gate && results.length === 0 && tasks.length === 1) {
      gate.held();
      await gate.released;
    }
    const index = Math.floor(results.length / 3);
    const task = tasks[index];
    if (!task) return say("done");
    const step = results.length % 3;
    if (step === 0) return call("bash", { command: `printf ${task.content} > ${task.file}` });
    if (step === 1) return call("bash", { command: `cat ${task.file}` });
    return call("report", { state: "ready", text: resultFor(task.file), evidence: `cat ${task.file} printed: ${results[index * 3 + 1]}` });
  };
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
    const results = completedResults(messages);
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
