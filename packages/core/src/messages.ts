import type { Trigger } from "@pivot/extension-api";
import { cardOf, renderQuestionCard, type CardQuestion } from "./question-card.ts";
import { triggerRefOf } from "./ids.ts";
import { languageName } from "./language.ts";
import { readPrompt, readSections } from "./prompt-files.ts";

export const MAX_CANDIDATE_CARDS = 8;
export const CARD_TEXT_MAX = 160;

export const MAIN_PROMPT = readPrompt("main.md");

// The fixed directive sentences of the cards and notices Main and Executors read; the values that vary stay in code.
const CARDS = readSections("cards.md");
const card = (key: string): string => {
  const text = CARDS[key];
  if (text === undefined) throw new Error(`cards.md has no section "${key}"`);
  return text;
};

// Appended after a role's core prompt: the core text is never replaced, only extended.
export function appendPrompt(base: string, suffix: string | undefined): string {
  return suffix === undefined || suffix.length === 0 ? base : `${base}\n\n${suffix}`;
}


// Told to every Executor, builtin or external: the one line naming this Ticket's own directory (not the shared work
// root every Ticket's sits under). A release verification found the built-in Executor writing a file into the
// work root because nothing in the text it reads named its own Ticket's directory; `agentChangeFor` appends this per
// Ticket, since the work root is fixed at host startup but each Ticket's directory is only known once it is assigned.
export function workDirText(workDir: string, ticketDir = workDir): string {
  const own = ticketDir === workDir ? "" : ` Your Ticket's directory is ${ticketDir}.`;
  return `Your Ticket's work directory is ${workDir}.${own} ${card("work-dir")}`;
}

// How Main answers a person: the reply tool in the thread when the source has a channel, plain text otherwise.
export function answerHow(threadKey: string, hasChannel: boolean): string {
  return hasChannel ? `reply in thread ${threadKey}` : card("plain-answer");
}

// The answer line of a card Main reads for a person's message: call the reply tool in the named thread, or answer in
// plain text when the source has no messenger. In a replay the rule held next to the message, but not in main.md alone.
export function answerLine(threadKey: string, hasChannel: boolean): string {
  return hasChannel ? `answer: in thread ${threadKey} (${card("reply-channel")})` : `answer: ${card("plain-answer")}`;
}

// What the Thread of a person's `/clear` is told (clear.ts): the command never reaches Main, so no run would answer it. A
// queued one says when the reset lands, so the person knows the message behind it is still answered.
export function clearedText(result: "cleared" | "queued"): string {
  return result === "cleared"
    ? "Main's session starts over now: earlier turns are no longer in its context. Tickets, Reports and this thread are unchanged."
    : "Main is working now, so its session starts over at its next step. Anything waiting behind the reset is answered in the fresh context.";
}

// The steer the loop stop places into a run that repeats the same tool calls (loop-stop.ts). It names the tools and
// the count so the model sees which calls it repeated. Main and the built-in Executor read different cards: what a
// repeated call holds back is the reply for Main and the next hand-off (a job's end, a person's message, a Report's
// answer) for an Executor.
export function loopSteerText(tools: readonly string[], rounds: number, section: "loop-steer" | "loop-steer-executor" = "loop-steer"): string {
  return `[pivot] ${card(section)}\ntools: ${tools.join(", ")}\nrounds: ${rounds}`;
}

/** Append only Core-selected destinations, reusing the delivery instruction when a policy is unavailable. */
export function replyReminder(directive: string | undefined, threadKeys: readonly string[]): string {
  return `[pivot] ${directive ?? card("reply-channel")}\nthreads: ${threadKeys.join(", ")}`;
}

// The tool result names the new Ticket's real answer destination, which can differ from the Trigger's.
export function createdText(shown: string, created: boolean, thread: string, title: string, hasChannel: boolean, opening?: "pending" | "failed"): string {
  const line = `ticket ${shown} ${created ? "created" : "already existed"}; its thread is ${thread}; title ${JSON.stringify(title)}`;
  if (opening === "pending") return `${line}\nThread opening is pending. The work was accepted, but the Executor may not have started. ${created ? `Reply in the thread where the work was requested to acknowledge acceptance; do not reply in ${thread} yet.` : "Do not announce the Ticket again."}`;
  if (opening === "failed") return `${line}\nThread opening failed; do not say the work has started or reply in ${thread}.`;
  if (!created) return line;
  const where = hasChannel ? `Reply in thread ${thread}` : "Answer in plain text in this conversation";
  return `${line}\nnext: ${where} now, in the person's language, with one short line naming the work by its title and saying you have started it. Do not wait for the executor.`;
}

// The one line the core may write into a new Ticket's Thread, and only when nobody else did: the Ticket exists and its
// id is in it, for a Thread that stayed silent past OPEN_NOTICE_DELAY_MS because the Main run that opened the Ticket
// answered nothing (outbox.ts `sweepOpenings`). It is not a start notice posted on every Ticket -- the normal path is
// Main's own `reply`, and this line never goes out when that reply landed -- and it carries no instruction, no promise
// and no title echo: only the two facts a person looking at an empty Thread is missing.
// `displayId`: `<slug>-<ticketId>`, or the bare id for a Ticket whose title left no slug (slug.ts).
export function openingText(displayId: string, title: string): string {
  return `ticket ${displayId} opened: ${title}`;
}

export function faultText(displayId: string, thread: string, title: string, hasChannel = true): string {
  return [
    `[fault ticket ${displayId}] ${answerHow(thread, hasChannel)}`,
    card("fault"),
    `title: ${title}`,
  ].join("\n");
}

// Grapheme clusters are what a reader sees as one character: a base and its combining marks, an emoji and its modifiers.
const SEGMENTER = new Intl.Segmenter(undefined, { granularity: "grapheme" });

// Cut to `max` UTF-16 units without splitting a character: an emoji is two units and a cut between them is not text anyone
// can read, while a Korean syllable is one and is never touched. Exported for a reader outside this file (`view-text.ts`).
export function cutGrapheme(text: string, max: number): string {
  if (text.length <= max) return text;
  let cut = "";
  for (const { segment } of SEGMENTER.segment(text)) {
    if (cut.length + segment.length > max) break;
    cut += segment;
  }
  return cut === "" ? [...text][0] ?? "" : cut;
}

// The title a person reads for a Ticket: the brief's first line, at most 80 characters. The cut keeps whole characters,
// because the title is also what a messenger names the Ticket's thread after (`openThread`).
export function titleOf(brief: string): string {
  const line = (brief.split("\n")[0] ?? "").trim();
  return line.length > 80 ? `${cutGrapheme(line, 77)}...` : line;
}

// The notice Main gets when the user types straight into a Ticket's Executor (`receive`'s `deliverTo`). Not a decision card
// like the ordinary relay: Main may only stop the ticket (create_ticket and deliver refuse it), so there is no candidate
// block. The wording and its card were fan-out's, which said the same thing; no model-facing sentence changed.
export function handoverNoticeText(trigger: Trigger, ticketId: string, reason: string): string {
  const ref = triggerRefOf(trigger.source, trigger.triggerId);
  return [
    `[trigger ${ref}] from ${trigger.author.name ?? trigger.author.id} in thread ${trigger.threadKeys[0]}`,
    `ticket ${ticketId} took it: ${reason}`,
    card("handover-action"),
  ].join("\n");
}

// How much of a replied-to message's text a card quotes. The whole text stays in the Trigger's record.
export const REPLY_TEXT_MAX = 300;

// What a person replied to, quoted on one line: Main and the Executor read which message the reply points at without
// fetching it. Undefined for a plain message, so a card without a reply is byte for byte what it was. `nameEntry` adds the
// conversation entry id a `ReplyTarget.entryId` carries, which is the id `read_entry` reads: an Executor has no such tool,
// so only Main's card asks for it.
export function replyOf(trigger: Trigger, nameEntry = false): string | undefined {
  const reply = trigger.replyTo;
  if (reply === undefined) return undefined;
  const who = reply.author === undefined ? undefined : (reply.author.name ?? reply.author.id);
  const from = who === undefined ? (reply.fromPivot === true ? " from Pivot" : "") : ` from ${who}${reply.fromPivot === true ? " (Pivot's own message)" : ""}`;
  const entry = nameEntry && reply.entryId !== undefined ? ` (conversation entry ${reply.entryId}, read it with read_entry)` : "";
  const head = `message ${triggerRefOf(trigger.source, reply.messageId)}${from}${entry}`;
  if (reply.text === undefined) return `${head} (its text could not be read)`;
  const flat = reply.text.replace(/\s+/g, " ").trim();
  if (flat === "") return `${head} (no text)`;
  return `${head}: "${flat.length > REPLY_TEXT_MAX ? `${cutGrapheme(flat, REPLY_TEXT_MAX - 3)}...` : flat}"`;
}

// The trigger card's line for a reply. Only Main reads this line, so it names the conversation entry id the reply carries:
// that is the id Main can read whole with `read_entry`, and an Executor's delivery of the same reply leaves it out.
export function replyLine(trigger: Trigger): string | undefined {
  const reply = replyOf(trigger, true);
  return reply === undefined ? undefined : `in reply to: ${reply}`;
}

// What Main adds to a delivery beside the person's words (`deliver`'s `context` and `pointsAt`). Both are optional, and a
// delivery with neither renders byte for byte what it did before they existed.
export interface DeliveryContext {
  /** Main's own reading: what the message points at and what the person wants. */
  readonly context?: string;
  /** The earlier message the delivered one points back at, read from its own Trigger record. */
  readonly pointsAt?: Trigger;
}

// How much of a pointed-at message a delivery quotes. A person's design message is often long, but the quote is context,
// not the mandate, and it lands on every resumed Executor once; the whole text stays in the Trigger's record.
export const POINTS_AT_TEXT_MAX = 2000;

function pointsAtQuote(trigger: Trigger): string {
  const author = trigger.author.name ?? trigger.author.id;
  const text = trigger.text;
  const quoted = text.length > POINTS_AT_TEXT_MAX ? `${cutGrapheme(text, POINTS_AT_TEXT_MAX)}... (first ${POINTS_AT_TEXT_MAX} of ${text.length} characters)` : text;
  return `${card("points-at")} (message ${triggerRefOf(trigger.source, trigger.triggerId)} from ${author}):\n${quoted}`;
}

// The labelled block after the person's words: Main's reading, marked as Main's, the quoted earlier message, and the rule
// that the person's words win. Empty when Main added nothing.
function contextLines(extra: DeliveryContext | undefined): string[] {
  const context = extra?.context?.trim();
  const pointsAt = extra?.pointsAt;
  if ((context === undefined || context === "") && pointsAt === undefined) return [];
  return [
    ...(context === undefined || context === "" ? [] : [`${card("main-context")}: ${context}`]),
    ...(pointsAt === undefined ? [] : [pointsAtQuote(pointsAt)]),
    card("context-rule"),
  ];
}

export function imageTrace(refs: readonly string[]): string {
  return `(${refs.length} image${refs.length === 1 ? "" : "s"} attached, ref ${refs.join(", ")})`;
}

export function withImageTrace(text: string, images: readonly { readonly ref: string }[] | undefined): string {
  return images?.length ? `${text}\n${imageTrace(images.map((image) => image.ref))}` : text;
}

export function deliveryText(trigger: Trigger, extra?: DeliveryContext): string {
  const author = trigger.author.name ?? trigger.author.id;
  const reply = replyOf(trigger);
  const message = `message ${triggerRefOf(trigger.source, trigger.triggerId)}${reply === undefined ? "" : `, in reply to ${reply}`}`;
  const refs = trigger.images?.flatMap((image) => image.ref === undefined ? [] : [image.ref]) ?? [];
  return [`The person (${author}) wrote in thread ${trigger.threadKeys[0]} (${message}): ${trigger.text}`, ...(refs.length === 0 ? [] : [imageTrace(refs)]), ...contextLines(extra)].join("\n");
}

// The text of an answer: every answered question with its id and text, then the person's words.
export function answerText(trigger: Trigger, questions: readonly { readonly id: string; readonly text: string }[], extra?: DeliveryContext): string {
  const answered = questions.map((question) => `${question.id} (${question.text.replace(/\s+/g, " ").trim()})`).join("; ");
  return [`This answers your question${questions.length === 1 ? "" : "s"}: ${answered}`, deliveryText(trigger, extra)].join("\n");
}

/** What a trigger card tells Main about Main's own questions to the person (#306). */
export interface MainQuestionNote {
  /** The questions this message named by id, which it closed. */
  readonly answered: readonly { readonly id: string; readonly text: string }[];
  /** Main's questions still waiting, after the close this message made. */
  readonly open: readonly CardQuestion[];
  /** The message names no id while more than one question is open: Main must not map it by position. */
  readonly ambiguous: boolean;
}

const questionIds = (items: readonly { readonly id: string; readonly text: string }[]): string =>
  items.map((item) => `${item.id} (${item.text.replace(/\s+/g, " ").trim()})`).join("; ");

/**
 * The lines a trigger card adds about Main's questions: the ones this message answered by id, the ambiguity it cannot be
 * read past, and what still waits. Empty when Main has none open and this message answered none, so a card without
 * questions is byte for byte what it was.
 */
export function mainQuestionLines(note: MainQuestionNote): string[] {
  const lines: string[] = [];
  if (note.answered.length > 0) lines.push(`${card("question-answered")}${note.answered.length === 1 ? "" : "s"}: ${questionIds(note.answered)}`);
  if (note.ambiguous) lines.push(card("question-ambiguous"));
  if (note.open.length > 0) lines.push(
    `${card("question-open")}: ${note.open.map(item => item.id).join(", ")}`,
    renderQuestionCard(cardOf(note.open)).text,
  );
  return lines;
}

// Appended to a plain delivery while questions are still open, so the Executor can withdraw what the message made moot.
export function openQuestionsLine(questions: readonly { readonly id: string; readonly text: string }[]): string {
  return `${card("open-questions")}: ${questionIds(questions)}`;
}

// The brief of a retried Assignment: the failed Report's text is data for the Executor, not an instruction to Pivot.
export function retryText(report: { readonly text: string } | null | undefined): string {
  return [
    card("retry-failed-head"),
    `You reported: ${report?.text ?? "(no text)"}`,
    card("retry-failed-tail"),
  ].join("\n");
}

// The first input of an Assignment whose conversation was compacted past the Ticket's first brief: that brief again, then
// what this Assignment adds (builtin-executor.ts).
export function briefAgainText(firstBrief: string, brief: string): string {
  return [card("brief-again-head"), "", firstBrief, "", card("brief-again-tail"), brief].join("\n");
}

// The language the Executor writes a person's Reports, questions and notes in, named once as a fact of the Ticket
// (language.ts). It is a line of its own because the brief beside it is Main's writing: a brief in English about a request
// written in Korean left the Executor answering in English, since "the language the person wrote in" was the brief it
// could see.
//
// The rule it serves is written once, in the Executor's own prompt (prompts/executor.md); this line only names the language.
// It goes into the conversation's instructions (place.ts `instructionsOf`), which every model call reads and which no
// compaction and no restart takes away, so it is said once per Ticket instead of riding on every Assignment and delivery:
// the same sentence repeated on every message cost a model its attention and a person their tokens.
export function reportLanguageLine(language: string): string {
  const name = languageName(language);
  // A code no table knows is named as the tag it is, and the line points back at it: "in cs" reads as if `cs` were a
  // language's name, and the model has to guess what it means.
  const label = name === language ? `${language} (a BCP 47 language tag)` : `${name} (${language})`;
  return `Report language: ${label}.`;
}

// The Ticket's own worktree of the repository Main named (ticket-task.ts `startOf`), and the line that replaces it when
// the worktree could not be made.
export function workspaceText(root: string, branch: string, base: string): string {
  return `This directory is a git worktree of ${root} on branch ${branch}, made from ${base}. ${card("workspace")}`;
}

export function workspaceFailedText(root: string, reason: string): string {
  // git's own message usually ends with a period; one is enough.
  return `${workspaceFailedHead(root)}${reason.replace(/\.+$/, "")}. ${card("workspace-failed")}`;
}

const workspaceFailedHead = (root: string): string => `The worktree of ${root} for this ticket could not be made: `;

// `instructions` with its workspace failure line swapped for `line` and every other byte kept; undefined when it has none.
// The line is looked for only where the core put it, right after the work-directory line, so the same words quoted in
// the profile above or the instance context below are never taken for it.
export function replaceWorkspaceFailed(instructions: string, workDir: string, root: string, line: string): string | undefined {
  // Both lines together, the directory being this Ticket's own: no text written before the Ticket existed holds them.
  const anchor = `${workDirText(workDir)}\n\n`;
  const at = instructions.indexOf(`${anchor}${workspaceFailedHead(root)}`);
  if (at < 0) return undefined;
  const from = at + anchor.length;
  const tail = card("workspace-failed");
  const to = instructions.indexOf(tail, from);
  return to < 0 ? undefined : instructions.slice(0, from) + line + instructions.slice(to + tail.length);
}

// Placed right after a mid-transcript instructions update in Main's request (instructions-notice.ts). Without it a model
// keeps following the old text it answered by earlier in the same conversation.
export function instructionsUpdatedText(): string {
  return card("instructions-updated");
}

export function retryFaultText(): string {
  return card("retry-fault");
}

// The first Assignment of a retry that moves the Ticket to another Executor, which starts without the earlier session.
export function retrySwitchText(brief: string, earlier: string | undefined): string {
  return [
    card("retry-switch-head"),
    ...(earlier === undefined ? [] : [`It reported: ${earlier}`]),
    "The ticket's brief:",
    brief,
  ].join("\n");
}

// What a trigger card tells Main about the Executors it can choose between; shown only when there is a choice.
export function executorsLine(executors: readonly { readonly id: string; readonly description: string }[], defaultId: string): string {
  const list = executors.map((item) => `${item.id}${item.id === defaultId ? " (default)" : ""}: ${item.description}`).join(" | ");
  return `${card("executors-choice")}: ${list}`;
}

const ENDED_WORDS = { completed: "had completed", dropped: "had been dropped", faulted: "had ended with a fault", failed: "had ended with a failed Report" } as const;

export type ResumedAfter = keyof typeof ENDED_WORDS;

/**
 * Main's own message to a Ticket (#692): no Trigger stands behind it, so the Executor reads that Main wrote it, never
 * that the person did. `key` is the note's name in the Ticket's record, the same one the delivery ledger keeps.
 */
export function mainNoteText(key: string, text: string): string {
  return [`${card("main-note-head")} (note ${key}): ${text}`, card("main-note-rule")].join("\n");
}

/** A Main note that reopened a Ticket that had ended (`deliver`'s `note` to a completed or dropped Ticket). */
export function mainResumeText(key: string, text: string, after: ResumedAfter): string {
  return [mainNoteText(key, text), `Your earlier work on this ticket ${ENDED_WORDS[after]}. ${card("resume-continue-main")}`].join("\n");
}

export function resumeText(trigger: Trigger, after: ResumedAfter, extra?: DeliveryContext): string {
  return [
    deliveryText(trigger, extra),
    `Your earlier work on this ticket ${ENDED_WORDS[after]}. ${card("resume-continue")}`,
  ].join("\n");
}
