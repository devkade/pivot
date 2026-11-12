import type { AssistantMessage } from "@earendil-works/pi-ai";
import { entryId } from "@pivot/extension-api";
import { parseCards } from "../follow/cards.ts";
import { ticketIdFrom } from "@pivot/core";
import { call, parseReport, parseTrigger, say, type Msg } from "../kit.ts";

export const SOURCE = { entry: entryId("discord") };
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
  return match ? { ticketId: ticketIdFrom(match[1]!), thread: match[2]! } : undefined;
}

// S4: the person's follow-up in the Ticket thread, the link post in another thread, and the texts Main answers with.
export const FOLLOW_TEXT = `FOLLOW: also write ${WORLD.file} containing ${WORLD.content}`;
export const FOLLOW_ASK = /also write (\S+) containing (\S+)/;
export const linkTextFor = (threadId: string): string =>
  `LINK: https://discord.com/channels/${GUILD_ID}/${threadId} also write ${WORLD.file} containing ${WORLD.content}`;
export const isFollowMessage = (content: string): boolean => content.startsWith("FOLLOW:") || content.startsWith("LINK:");
export const followAckFor = (ticketId: string): string => `following up on ${ticketId}`;
export const explainFor = (ticketId: string): string => `ticket ${ticketId} is stopped and was not reopened`;

export type Play =
  | "asks"
  | "gateway-drop"
  | "receive-fails-once"
  | "abort-then-kill"
  | "abort-held"
  | "follow"
  | "follow-live"
  | "follow-wait"
  | "link"
  | "stopped"
  | "attention"
  | "attention-away"
  | "stop"
  | "stop-resumed"
  | "retry"
  | "compact";
export type Quiescence =
  | "tickets"
  | "notes"
  | "aborted"
  | "settled"
  | "mixed"
  | "followed"
  | "stopped-follow"
  | "attention"
  | "blocked"
  | "stopped"
  | "completed-after-retry"
  | "compacted";

// S3: five asks, five files.
export const FIVE = [
  { file: "a.txt", content: "aa" },
  { file: "b.txt", content: "bb" },
  { file: "c.txt", content: "cc" },
  { file: "d.txt", content: "dd" },
  { file: "e.txt", content: "ee" },
] as const;

// S6: which Executor model call is held for good (the stop aborts it, nothing ever answers it), and in which Ticket
// thread the person writes `stop`.
export interface StopSpec {
  // Index of the task (0: the brief, 1: the follow-up that resumed the Ticket) whose first model call hangs.
  readonly heldTask: number;
  // Only the Ticket whose brief names this file holds; absent: every Ticket does.
  readonly heldFile?: string;
  // The file of the ask whose Ticket thread gets the person's `stop`.
  readonly target: string;
}

export interface Scenario {
  // Person messages the child posts in the run phase, in order.
  readonly asks: readonly string[];
  readonly play: Play;
  readonly quiescence: Quiescence;
  // The Executor ends its first run without a Report and reports after the nudge.
  readonly nudge?: boolean;
  // The Executor model does no work; the executor extension calls core.report itself right after start.
  readonly extensionReports?: boolean;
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
  // S5: the Executor asks (progress with a question) or blocks, ends its run, and finishes after the answer; Main asks the
  // person, links the answer with deliver; the child plays the person unless the play is attention-away.
  readonly attention?: "ask" | "block";
  // S6: the Executor model call named here is held until the stop aborts it; the child plays the person writing `stop`.
  readonly stop?: StopSpec;
  // S6: the first run reports failed; the child plays the person asking to retry.
  readonly retry?: boolean;
  // S8: Main runs with a small context window; filler Triggers fill it until one compaction, then the person asks for the
  // status and for old work.
  readonly compact?: boolean;
  // S8: the compaction may fail on every open; a degraded Health entry makes the person post one more filler.
  readonly compactRetry?: boolean;
}

const HELLO_ASK = askFor(HELLO.file, HELLO.content);

// S8 (scenario `compact`): two Tickets wait for the person (A, B), one completes (C, the old invoice work).
export const COMPACT_A = { file: "alpha.txt", content: "aa" } as const;
export const COMPACT_B = { file: "beta.txt", content: "bb" } as const;
export const COMPACT_C = { file: "invoice.txt", content: "q3" } as const;
export const COMPACT_ASKS = [COMPACT_A, COMPACT_B, COMPACT_C] as const;
export const COMPACT_QUESTION = "which format should the file use?";
export const FILLER_PAD = "FILLER: pad";
export const FILLER_TURN = "FILLER: turn";
export const FILLER_AFTER = "FILLER: after";
export const STATUS_TEXT = "STATUS?";
export const OLD_TEXT = "OLD:invoice";
export const fillerReplyFor = (text: string): string => `noted ${text}`;
export const statusReplyFor = (ticketIds: readonly string[]): string => `status: ${ticketIds.join(" ")}`;
export const resumedReplyFor = (ticketId: string): string => `resumed ${ticketId}`;
export const againFor = (file: string): string => `${file} written again`;
// About 25k tokens at chars/4: one assistant message larger than Durable's default keepRecentTokens (20000), so exactly one
// cut exists after it and later small turns never make a second one.
export const PAD_TEXT = "pad ".repeat(25_000);
// The faux Main's context window: Durable's default reserve (16384) puts the blocking threshold at about 15.6k tokens.
export const COMPACT_CONTEXT_WINDOW = 32_000;

export const SCENARIOS: Readonly<Record<string, Scenario>> = {
  single: { asks: [HELLO_ASK], play: "asks", quiescence: "tickets" },
  nudge: { asks: [HELLO_ASK], play: "asks", quiescence: "tickets", nudge: true },
  "extension-report": { asks: [HELLO_ASK], play: "asks", quiescence: "tickets", extensionReports: true },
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
  // S5: the Executor writes hello.txt and asks about the second file (Attention); the child plays the person answering.
  ask: { asks: [HELLO_ASK], play: "attention", quiescence: "attention", attention: "ask" },
  // S5: the same story, but the Executor reports blocked (Blocked).
  block: { asks: [HELLO_ASK], play: "attention", quiescence: "blocked", attention: "block" },
  // S5: the child plays only the ask; the test parent posts the answer while Pivot is down.
  "ask-down": { asks: [HELLO_ASK], play: "attention-away", quiescence: "attention", attention: "ask" },
  // S6: the first Executor model call is held; the person writes `stop` in the Ticket thread.
  stop: { asks: [HELLO_ASK], play: "stop", quiescence: "stopped", follow: true, stop: { heldTask: 0, heldFile: HELLO.file, target: HELLO.file } },
  // S6: RESULT1 is posted, a follow-up resumes the Ticket, its Executor call is held, then the person writes `stop`.
  "stop-resumed": { asks: [HELLO_ASK], play: "stop-resumed", quiescence: "stopped", follow: true, stop: { heldTask: 1, heldFile: HELLO.file, target: HELLO.file } },
  // S6: the child plays only the ask; the test parent posts `stop` while Pivot is down.
  "stop-down": { asks: [HELLO_ASK], play: "asks", quiescence: "stopped", follow: true, stop: { heldTask: 0, heldFile: HELLO.file, target: HELLO.file } },
  // S6: two Tickets, the second one held and stopped; the first Completes.
  "stop-two": {
    asks: [HELLO_ASK, askFor(WORLD.file, WORLD.content)],
    play: "stop",
    quiescence: "stopped",
    follow: true,
    stop: { heldTask: 0, heldFile: WORLD.file, target: WORLD.file },
  },
  // S6: the first run reports failed; the person asks to retry; the second run reports ready.
  "retry-failed": { asks: [HELLO_ASK], play: "retry", quiescence: "completed-after-retry", follow: true, retry: true },
  // S8: three Tickets, a padding filler, a filler turn that compacts, then STATUS? and OLD:invoice (played idempotently).
  compact: { asks: COMPACT_ASKS.map((a) => askFor(a.file, a.content)), play: "compact", quiescence: "compacted", compact: true },
  "compact-limit": { asks: COMPACT_ASKS.map((a) => askFor(a.file, a.content)), play: "compact", quiescence: "compacted", compact: true, compactRetry: true },
};

// The Main Session: hands work over, relays Reports and fault notes with reply, and ends everything else with empty text.
// A run's final text answers the person's message it handled (1501745); empty text is the choice to stay silent, so the
// scenarios count only the replies they script.
export function mainRouter(messages: readonly Msg[]): AssistantMessage {
  const last = messages.at(-1)!;
  const report = parseReport(last.text);
  if (report) return call("reply", { threadKey: report.thread, text: report.body });
  const fault = parseFault(last.text);
  if (fault) return call("reply", { threadKey: fault.thread, text: faultReplyFor(fault.ticketId) });
  const trigger = last.role === "user" ? parseTrigger(last.text) : undefined;
  if (!trigger) return say("");
  const ask = trigger.body.split("\n").find((line) => WRITE_ASK.test(line));
  if (ask) return call("create_ticket", { triggerRef: trigger.ref, brief: ask });
  return say("");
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
    if (trigger && done) return call("reply", { threadKey: trigger.thread, text: followAckFor(ticketIdFrom(done[1]!)) });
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
    if (!card) return say("");
    return call("deliver", { triggerRef: trigger.ref, ticketId: card.ticketId, ...(wantsLink ? { attachThread: true } : {}) });
  }
  return mainRouter(messages);
}

// S5: what the Executor asks, what Main asks the person, and the person's answer.
export const ASK_PROGRESS = "first file done; the second file needs your answer";
export const ASK_QUESTION = "what should the second file be called and what should it contain?";
export const BLOCKED_TEXT = "cannot choose the second file without you";
export const ANSWER_TEXT = `ANSWER: write ${WORLD.file} containing ${WORLD.content}`;
export const ANSWER_ASK = /ANSWER: write (\S+) containing (\S+)/;
export const isAnswerMessage = (content: string): boolean => content.startsWith("ANSWER:");
export const questionFor = (text: string): string => `question: ${text}`;
// The question lines of a Report relay (an item the Report opened or escalated) and of a candidate card.
export const RELAY_QUESTION = /^question (\S+) \((?:blocking|non-blocking)\): (.*)$/gm;
export const CARD_QUESTION = /^ {2}question: (\S+) \(/;

// The Main Session of the S5 scenarios: asks the person what a Report asks (reply in the Ticket thread), links the person's
// answer with deliver and the ids on the candidate card, relays everything else as S2's Main does.
export function attentionMainRouter(messages: readonly Msg[]): AssistantMessage {
  const last = messages.at(-1)!;
  if (last.role === "user") {
    const report = parseReport(last.text);
    if (report) {
      const opened = new RegExp(RELAY_QUESTION.source, "m").exec(last.text);
      return call("reply", { threadKey: report.thread, text: opened ? questionFor(opened[2]!) : report.body });
    }
    const trigger = parseTrigger(last.text);
    if (trigger?.body.split("\n").some(isAnswerMessage)) {
      const card = parseCards(trigger.body)[0];
      const ids = trigger.body.split("\n").flatMap((line) => CARD_QUESTION.exec(line)?.[1] ?? []);
      if (!card || ids.length === 0) return say("");
      return call("deliver", { triggerRef: trigger.ref, ticketId: card.ticketId, answers: ids });
    }
  }
  return mainRouter(messages);
}

// The Executor model of the S5 scenarios. Steps count the completed tool results (write, read back, report), so a resumed
// generation continues the same story: report a question (ask) or blocked (block), end the run, and after the answer's user
// turn write the file it names and report ready.
export function attentionExecRouter(kind: "ask" | "block", onIdle: () => void): (messages: readonly Msg[]) => AssistantMessage {
  return (messages) => {
    const brief = messages.find((m) => m.role === "user")?.text ?? "";
    const write = WRITE_ASK.exec(brief);
    if (!write) return say("nothing to do");
    const answer = messages
      .filter((m) => m.role === "user")
      .map((m) => ANSWER_ASK.exec(m.text))
      .find((found) => found !== null);
    const results = completedResults(messages);
    const step = results.length;
    if (step === 0) return call("bash", { command: `printf ${write[2]} > ${write[1]}` });
    if (step === 1) return call("bash", { command: `cat ${write[1]}` });
    if (step === 2) {
      return kind === "ask"
        ? call("report", { state: "progress", text: ASK_PROGRESS, question: ASK_QUESTION })
        : call("report", { state: "blocked", text: BLOCKED_TEXT });
    }
    if (!answer) {
      onIdle();
      return say("waiting for the person");
    }
    const [, file, content] = answer as unknown as [string, string, string];
    if (step === 3) return call("bash", { command: `printf ${content} > ${file}` });
    if (step === 4) return call("bash", { command: `cat ${file}` });
    if (step === 5) return call("report", { state: "ready", text: resultFor(file), evidence: `cat ${file} printed: ${results[4]}` });
    return say("done");
  };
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
    if (!write || scenario.extensionReports) return say("nothing to do");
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

// S6: the person's stop and retry requests, the confirmations Main answers with, and the Executor's failure text.
export const STOP_TEXT = "STOP: please stop this ticket now";
export const RETRY_TEXT = "RETRY: please run that again";
export const FAILED_TEXT = "could not finish the file";
export const isStopMessage = (content: string): boolean => content.startsWith("STOP:");
export const isRetryMessage = (content: string): boolean => content.startsWith("RETRY:");
export const stopConfirmFor = (ticketId: string): string => `ticket ${ticketId} is stopped and will not resume`;
export const retryAckFor = (ticketId: string): string => `retrying ${ticketId}`;

// The Main Session of the S6 scenarios: calls stop_ticket or retry_ticket for the Ticket on the candidate card when the
// person asks, confirms once in the thread the person wrote in, and otherwise behaves as S4's Main.
export function stopMainRouter(messages: readonly Msg[]): AssistantMessage {
  const last = messages.at(-1)!;
  if (last.role === "toolResult") {
    const stopped = /^ticket (\S+) (?:stopped|already stopped|already ended as )/.exec(last.text);
    const retried = /^ticket (\S+) retried as assignment/.exec(last.text);
    const trigger = stopped || retried ? lastTrigger(messages) : undefined;
    if (trigger && stopped) return call("reply", { threadKey: trigger.thread, text: stopConfirmFor(ticketIdFrom(stopped[1]!)) });
    if (trigger && retried) return call("reply", { threadKey: trigger.thread, text: retryAckFor(ticketIdFrom(retried[1]!)) });
  }
  const trigger = last.role === "user" ? parseTrigger(last.text) : undefined;
  const line = trigger?.body.split("\n").find((l) => isStopMessage(l) || isRetryMessage(l));
  if (trigger && line) {
    const card = parseCards(trigger.body).find((c) => c.via.includes("thread")) ?? parseCards(trigger.body)[0];
    if (!card) return say("");
    return call(isStopMessage(line) ? "stop_ticket" : "retry_ticket", { ticketId: card.ticketId });
  }
  return followMainRouter(messages);
}

const hangUntilAbort = (signal?: AbortSignal): Promise<never> =>
  new Promise<never>((_, reject) => {
    const aborted = () => reject(new Error("model call aborted"));
    if (signal?.aborted) aborted();
    else signal?.addEventListener("abort", aborted, { once: true });
  });

// The Executor model of the S6 stop scenarios: S4's story (three tool results per task), except that the first model call
// of the held task never returns; only a stop ends it.
export function stopExecRouter(spec: StopSpec, gate: { held(): void }): (messages: readonly Msg[], signal?: AbortSignal) => Promise<AssistantMessage> {
  return async (messages, signal) => {
    const tasks = messages
      .filter((m) => m.role === "user")
      .flatMap((m, index) => {
        const found = (index === 0 ? WRITE_ASK : FOLLOW_ASK).exec(m.text);
        return found ? [{ file: found[1]!, content: found[2]! }] : [];
      });
    const results = completedResults(messages);
    const index = Math.floor(results.length / 3);
    const task = tasks[index];
    if (!task) return say("done");
    if (index === spec.heldTask && results.length === index * 3 && (spec.heldFile === undefined || tasks[0]!.file === spec.heldFile)) {
      gate.held();
      return hangUntilAbort(signal);
    }
    const step = results.length % 3;
    if (step === 0) return call("bash", { command: `printf ${task.content} > ${task.file}` });
    if (step === 1) return call("bash", { command: `cat ${task.file}` });
    return call("report", { state: "ready", text: resultFor(task.file), evidence: `cat ${task.file} printed: ${results[index * 3 + 1]}` });
  };
}

// The Executor model of retry-failed: the first run reports failed and ends; once a second user turn (the retry) is in the
// conversation, it writes the file, reads it back and reports ready.
export function retryExecRouter(): (messages: readonly Msg[]) => AssistantMessage {
  return (messages) => {
    const brief = messages.find((m) => m.role === "user")?.text ?? "";
    const write = WRITE_ASK.exec(brief);
    if (!write) return say("nothing to do");
    const users = messages.filter((m) => m.role === "user").length;
    const results = completedResults(messages);
    if (users === 1) return results.length === 0 ? call("report", { state: "failed", text: FAILED_TEXT }) : say("done");
    const step = Math.max(0, results.length - 1);
    if (step === 0) return call("bash", { command: `printf ${write[2]} > ${write[1]}` });
    if (step === 1) return call("bash", { command: `cat ${write[1]}` });
    if (step === 2) return call("report", { state: "ready", text: resultFor(write[1]!), evidence: `cat ${write[1]} printed: ${results[2]}` });
    return say("done");
  };
}

// S8: the Main Session of scenario `compact`. Asks become Tickets and Reports are relayed as S2's Main does; a filler gets one
// reply in its thread and the padding filler then ends its turn with PAD_TEXT; STATUS? lists the Tickets and answers with
// the live ids; OLD:invoice finds the old Ticket and delivers to it (a Resume).
export function compactMainRouter(messages: readonly Msg[]): AssistantMessage {
  const last = messages.at(-1)!;
  const trigger = lastTrigger(messages);
  const lines = trigger?.body.split("\n") ?? [];
  if (last.role === "toolResult") {
    if (!trigger) return say("ok");
    if (last.text.startsWith("tickets:")) {
      const listed = [...last.text.matchAll(/^ticket (\S+) \((\S+)\)/gm)];
      if (lines.includes(OLD_TEXT)) {
        const found = listed[0]?.[1];
        return found ? call("deliver", { triggerRef: trigger.ref, ticketId: found }) : call("reply", { threadKey: trigger.thread, text: "nothing found" });
      }
      const live = listed.filter((m) => m[2] !== "completed" && m[2] !== "dropped" && m[2] !== "stopped").map((m) => ticketIdFrom(m[1]!));
      return call("reply", { threadKey: trigger.thread, text: statusReplyFor(live) });
    }
    const resumed = /^ticket (\S+) (?:delivered|resumed)/.exec(last.text);
    if (resumed) return call("reply", { threadKey: trigger.thread, text: resumedReplyFor(ticketIdFrom(resumed[1]!)) });
    return say(lines.includes(FILLER_PAD) ? PAD_TEXT : "ok");
  }
  const report = parseReport(last.text);
  if (report) return mainRouter(messages);
  const shown = last.role === "user" ? parseTrigger(last.text) : undefined;
  const filler = shown?.body.split("\n").find((line) => line.startsWith("FILLER:"));
  if (shown && filler) return call("reply", { threadKey: shown.thread, text: fillerReplyFor(filler) });
  if (shown?.body.split("\n").includes(STATUS_TEXT)) return call("find_tickets", {});
  if (shown?.body.split("\n").includes(OLD_TEXT)) return call("find_tickets", { text: "invoice" });
  return mainRouter(messages);
}

// S8: the Executor of scenario `compact`. alpha and beta report progress with a question and wait; invoice writes, reads
// back and reports ready, and reports ready again when a Resume brings a new user turn.
export function compactExecRouter(messages: readonly Msg[]): AssistantMessage {
  const brief = messages.find((m) => m.role === "user")?.text ?? "";
  const write = WRITE_ASK.exec(brief);
  if (!write) return say("nothing to do");
  const [, file, content] = write as unknown as [string, string, string];
  const results = completedResults(messages);
  const last = messages.at(-1)!;
  if (file !== COMPACT_C.file) {
    if (results.length === 0) return call("report", { state: "progress", text: `working on ${file}`, question: COMPACT_QUESTION });
    return say("waiting for the person");
  }
  if (results.length === 0) return call("bash", { command: `printf ${content} > ${file}` });
  if (results.length === 1) return call("bash", { command: `cat ${file}` });
  if (results.length === 2) return call("report", { state: "ready", text: resultFor(file), evidence: `cat ${file} printed: ${results[1]}` });
  if (last.role === "user") return call("report", { state: "ready", text: againFor(file) });
  return say("done");
}
