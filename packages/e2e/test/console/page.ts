// The console page in a real browser, against the host's real HTTP server and the page's real files. The core behind the
// server is a fake that serves fixed Tickets and conversations, records what the page sends and streams nothing live:
// the page is what is under test, not Pivot.
import { execFile } from "node:child_process";
import { rmSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { Models } from "@earendil-works/pi-ai";
import { createNodePiImages } from "@earendil-works/pi-durable/images/pi-images/node";
import type { BlockEvent } from "@pivot/extension-api";
import { CoreError, type ConsoleCore, type ConversationActivity, type PartialAnswer } from "@pivot/core";
import { startHostServer, updateOff, type HostServer, type HostServerOptions, type UpdateState } from "@pivot/host";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";

const HERE = dirname(fileURLToPath(import.meta.url));
const CONSOLE_DIR = resolve(HERE, "../../../console");
// Vite is a devDependency of the console package, resolved from the console's own manifest so the build finds it
// whether npm hoisted it to the repository's node_modules or pnpm linked it beside the package.
const VITE = join(dirname(createRequire(join(CONSOLE_DIR, "package.json")).resolve("vite/package.json")), "bin/vite.js");

let builtDir: Promise<string> | undefined;
/** The page the source builds to, built once per process into a directory of its own: never a stale `dist/`. */
export function builtPage(): Promise<string> {
  builtDir ??= (async () => {
    const out = await mkdtemp(join(tmpdir(), "pivot-console-"));
    process.once("exit", () => rmSync(out, { recursive: true, force: true }));
    // The suites of one run build side by side into their own directories; Vite's lock is for one project's one build.
    await promisify(execFile)(process.execPath, [VITE, "build", CONSOLE_DIR, "--outDir", out, "--emptyOutDir", "--bypass-lock"]);
    return out;
  })();
  return builtDir;
}

export interface FakeEntry {
  readonly id: string;
  readonly at: number;
  readonly kind: string;
  readonly text?: string;
  // A tool step's fields, as the core writes them.
  readonly tool?: string;
  readonly args?: string;
  readonly callId?: string;
  readonly isError?: boolean;
  // An assistant line's turn, as the core writes it (core/src/entries.ts): "provider/model", the level and the usage.
  readonly model?: string;
  readonly thinkingLevel?: string;
  readonly usage?: { readonly input: number; readonly output: number; readonly cacheRead: number; readonly cacheWrite: number; readonly totalTokens: number; readonly cost: number };
  /** `report` only: the Executor's own fields, as the core serves them (widen by kind in a test fixture). */
  readonly report?: {
    readonly state: string;
    readonly text: string;
    readonly evidence?: string;
    readonly ticketId?: string;
    readonly picture?: unknown;
    readonly surface?: unknown;
    /** The Interview surface the Report asked its questions with, as the core serves it (`{ messages }`). */
    readonly interview?: unknown;
    readonly seq?: number;
    readonly receivedAt?: number;
    /** The news form of a progress Report, as the core stores it on the entry. */
    readonly note?: boolean;
  };
  /** `question` only (#306): one of Main's own questions, as the core serves it on the entry it asked or closed. */
  readonly question?: {
    readonly event: "asked" | "closed";
    readonly context?: import("@pivot/extension-api").QuestionContext;
    readonly id: string;
    readonly text?: string;
    readonly kind?: "choice" | "text";
    readonly options?: readonly { readonly key: string; readonly number?: number; readonly label: string; readonly result: string; readonly recommended?: boolean; readonly pros?: string; readonly cons?: string }[];
    readonly input?: "short" | "long" | "number" | "date";
    readonly blocking?: boolean;
    readonly askedAt?: number;
    readonly at?: number;
    readonly by?: "answer" | "withdrawn";
  };
  /** `decision` only (#693): one pending decision or explicit approval snapshot from Main's durable ledger. */
  readonly decision?: {
    readonly record: "pending" | "approval";
    readonly id: string;
    readonly source:
      | { readonly kind: "question"; readonly questionId: string }
      | { readonly kind: "message"; readonly triggerRef: string; readonly threadKey?: string }
      | { readonly kind: "ticket"; readonly ticketId: string; readonly reportSeq?: number }
      | { readonly kind: "main" };
    readonly scope: { readonly kind: string; readonly target: string; readonly into?: string };
    readonly resultingAction: string;
    readonly state: string;
    readonly questionId?: string;
    readonly decisionId?: string;
    readonly quote?: string;
    readonly standing?: boolean;
    readonly askedAt?: number;
    readonly grantedAt?: number;
    readonly updatedAt: number;
    readonly at: number;
  };
}

export interface FakeTicket {
  readonly ticketId: string;
  readonly displayId?: string;
  readonly model?: { readonly provider: string; readonly model: string };
  readonly thinkingLevel?: string;
  readonly title: string;
  readonly status: string;
  readonly updatedAt: number;
  /** The rest of the core's Ticket view, for an ended Ticket's summary. */
  readonly startedAt?: number;
  readonly assignments?: number;
  /** The directory the Ticket's Executor works in, as `TicketView.workingDir`; a file picture reads inside it. */
  readonly workingDir?: string;
  /** The Ticket's own directory, as `TicketView.ticketDir`: the boundary for a Report file picture. */
  readonly ticketDir?: string;
  /** The Ticket's git worktree inside `ticketDir`, as `TicketView.worktreeDir`; legacy worktree-relative paths resolve there. */
  readonly worktreeDir?: string;
  readonly outcome?: { readonly state: "ready" | "dropped"; readonly text: string; readonly evidence?: string; readonly endedAt: number };
  /** The entry that started it: the console's own source ("user") unless a messenger's is named. */
  readonly source?: string;
  /** Its open questions, oldest first, as the core lists them. */
  readonly questions?: readonly { readonly id: string; readonly text: string; readonly blocking: boolean; readonly askedAt: number; readonly reportSeq?: number }[];
  /** Its newest Report (the outcome for an ended Ticket), as the core's list summary carries it. */
  readonly latestReport?: { readonly state: string; readonly text: string; readonly receivedAt: number; readonly seq?: number; readonly heartbeat?: boolean };
}

export interface ConsoleFixture {
  /** Asks for the host's picture intake: a test that pastes images needs it, and every other fixture skips its startup. */
  readonly images?: boolean;
  readonly activity?: Readonly<Record<string, ConversationActivity>>;
  /** The instance's ticket tree exposed to Main's local media reader. */
  readonly ticketFileRoot?: string;
  /** The live view catalogs `/api/access` reports, as enabled view extensions publish them. */
  readonly catalogs?: unknown;
  readonly tickets: readonly FakeTicket[];
  /** Entries per conversation: `main`, or a Ticket's id. */
  readonly entries: Readonly<Record<string, readonly FakeEntry[]>>;
  /** The Health board's entries; unset, it has none. */
  readonly health?: readonly { readonly key: string; readonly status: string; readonly detail: string; readonly updatedAt: number }[];
  /** GET /api/update: the host's update state; unset, the route answers `unavailable` and the header draws no chip. */
  readonly update?: UpdateState;
  readonly usage?: HostServerOptions["usage"];
  /** The Inbox marks the page starts with, keyed by Ticket; unset, nothing was opened or handled. */
  readonly inbox?: Readonly<Record<string, Partial<FakeMark>>>;
}

// The core's list cursor: `<updatedAt>:<ticketId>` of a page's last item.
const cursorOf = (ticket: { updatedAt: number; ticketId: string }) => `${ticket.updatedAt}:${ticket.ticketId}`;

// The Inbox's marks, as the fake core keeps them: the core's own rules, without the notes or the store.
type FakeReportRef = { seq?: number; receivedAt: number };
type FakeMark = {
  seen: FakeReportRef | null;
  handled: (FakeReportRef & { state: string; text: string; at: number; how: string }) | null;
  aside: string[];
};
type FakeInboxAction =
  | { kind: "seen"; ticketId: string; report?: FakeReportRef }
  | { kind: "handle"; ticketId: string; how: "read" | "explicit" | "reply"; report?: FakeReportRef }
  | { kind: "unhandle" | "unread"; ticketId: string }
  | { kind: "question-seen" | "aside" | "unaside"; ticketId: string; questionId: string };
const RESULT_STATES: Readonly<Record<string, true>> = { ready: true, failed: true, dropped: true };
const sameRef = (a: FakeReportRef, b: FakeReportRef): boolean => (a.seq !== undefined && b.seq !== undefined ? a.seq === b.seq : a.receivedAt === b.receivedAt);

export interface ConsoleServer {
  readonly url: string;
  /** The bodies of every POST /api/say, /api/deliver and /api/answer, in order. */
  readonly sent: { readonly route: "say" | "deliver" | "answer"; readonly body: unknown }[];
  /** The Ticket id of every stop the core was asked for, in order. */
  readonly stopped: string[];
  /** One "main" for every abort of Main's run the core was asked for. */
  readonly aborted: string[];
  /** The input of every compaction the core was asked for, in order; each ends at once, compacted to a tenth. */
  readonly compacted: unknown[];
  /** The input of every `/clear` the core was asked for, in order; each answers as if Main were mid-turn. */
  readonly cleared: unknown[];
  /** `hold` keeps the next compaction running until `release` ends it, compacted to a tenth, or the page aborts it. */
  readonly compaction: { hold(): void; release(): void };
  /**
   * Hands `entries` to every open follow of `conversation` ("main" or a Ticket id), as the core does when one is written.
   * When nothing follows it yet, the next follow of it is handed them once, as the core's `after` replay would.
   */
  push(conversation: string, entries: readonly FakeEntry[]): void;
  /** Hands the answer being written (or its clear) to every open follow of `conversation`, as the core does. */
  partial(conversation: string, partial: PartialAnswer | null): void;
  /** Replaces the live view catalogs `/api/access` reports, as an extension change and host swap do. */
  setCatalogs(catalogs: unknown): void;
  activity(conversation: string, activity: ConversationActivity | undefined): void;
  /** Every follow the page has open: its conversation and whether it asked for block events. */
  readonly follows: readonly { readonly conversation: string; readonly blocks: boolean }[];
  /** Changes a Ticket as the core holds it (its status, outcome, activity), as a period starting or ending would. */
  update(ticketId: string, change: Partial<FakeTicket>): void;
  /** Whatever the host's next GET /api/update answers; `undefined` turns the check off, as `update.check: false` does. */
  setUpdate(state: UpdateState | undefined): void;
  /** Ends every open follow, as a host that goes away does; a page then reopens its follows on its own. */
  dropFollows(): void;
  /** Holds the next message in flight until `release`, whether it goes to Main or to a Ticket's Executor, so a test can act while the composer waits. */
  readonly say: { hold(): void; release(): void };
  /** Makes the next answer request fail, as a host or core that is down would; the card keeps the answer and retries. */
  readonly answer: { failNext(): void; loseNext(): void };
  close(): Promise<void>;
}

// The core's ConversationRef: "main", or `{ ticketId }`.
function keyOf(conversation: unknown): string {
  if (conversation === "main") return "main";
  if (typeof conversation === "object" && conversation !== null && "ticketId" in conversation && typeof conversation.ticketId === "string") return conversation.ticketId;
  throw new Error(`not a conversation: ${JSON.stringify(conversation)}`);
}

type Listener = {
  readonly key: string;
  readonly listener: (entries: readonly FakeEntry[]) => void;
  readonly partial?: (partial: PartialAnswer | undefined) => void;
  readonly blocks?: (events: readonly BlockEvent[]) => void;
  readonly activity?: (activity: ConversationActivity | undefined) => void;
  /** The generation a `partial` handed this listener, for the synthesised block events. */
  gen?: string;
  readonly end: () => void;
};

type CoreTicket = { -readonly [K in keyof FakeTicket]: FakeTicket[K] };

// A gate one test holds closed across a message a person sends, to Main or to a Ticket's Executor: the HTTP request
// stays in flight at the core while the page is used.
type SayGate = { hold(): void; release(): void; wait(): Promise<void> };
function sayGate(): SayGate {
  let held: { promise: Promise<void>; resolve: () => void } | undefined;
  return {
    hold() {
      const { promise, resolve } = Promise.withResolvers<void>();
      held = { promise, resolve };
    },
    release() {
      const current = held;
      held = undefined;
      current?.resolve();
    },
    async wait() {
      const current = held;
      if (current !== undefined) await current.promise;
    },
  };
}

// A stop, a resume or a test's `update` changes a Ticket, so the core keeps its own copy of the list.
// The core's manual compaction, as the page sees it: a conversation of 823,000 tokens, and a request that ends at once,
// or, while held, runs until it is released or aborted.
function fakeCompaction(compacted: unknown[]) {
  const TOKENS = 823_000;
  type Last = { requestId: string; state: string; startedAt: number; endedAt?: number; tokensBefore: number; tokensAfter?: number };
  let last: Last | undefined;
  let held = false;
  const running = () => (last?.state === "running" ? [{ trigger: "manual", blocking: false, attempt: 1 }] : []);
  return {
    hold: () => void (held = true),
    release() {
      held = false;
      if (last?.state === "running") last = { ...last, state: "compacted", endedAt: last.startedAt + 2_500, tokensAfter: TOKENS / 10 };
    },
    status: () => ({ tokens: last?.tokensAfter ?? TOKENS, running: running(), ...(last === undefined ? {} : { last }) }),
    compact: async (input: { requestId: string }) => {
      compacted.push(input);
      if (last?.state === "running") return { result: "busy", running: running() };
      last = held
        ? { requestId: input.requestId, state: "running", startedAt: Date.now(), tokensBefore: TOKENS }
        : { requestId: input.requestId, state: "compacted", startedAt: 1_000, endedAt: 3_500, tokensBefore: TOKENS, tokensAfter: TOKENS / 10 };
      return { result: "started", compaction: { ...last, state: "running" } };
    },
    abortCompaction: async () => {
      if (last?.state !== "running") return { aborted: 0, blocking: 0 };
      last = { ...last, state: "aborted", endedAt: Date.now() };
      return { aborted: 1, blocking: 0, last };
    },
  };
}

function fakeCore(
  fixture: ConsoleFixture,
  tickets: CoreTicket[],
  sent: ConsoleServer["sent"],
  stopped: string[],
  listeners: Set<Listener>,
  backlog: Map<string, FakeEntry[]>,
  compaction: ReturnType<typeof fakeCompaction>,
  cleared: unknown[],
  aborted: string[],
  marks: Record<string, FakeMark>,
  mainQuestions: Map<string, NonNullable<FakeEntry["question"]>>,
  gate: SayGate,
  answerFault: { next: boolean; lose: boolean; seen: Set<string> },
): ConsoleCore {
  const reads = new Set<string>();
  const snapshot = () => {
    const waiting = [
      ...[...mainQuestions.values()].map(question => ({ ...question, source: { kind: "main" } })),
      ...tickets.flatMap(ticket => (ticket.questions ?? []).map(question => ({ ...question, source: { kind: "ticket", ticketId: ticket.ticketId, displayId: ticket.displayId, title: ticket.title } }))),
    ].map(question => {
      const owner = "ticketId" in question.source ? question.source.ticketId : "main";
      return { ...question, aside: marks[owner]?.aside.includes(question.id), seenAt: reads.has(JSON.stringify([owner, question.id])) ? 1 : undefined };
    }).sort((a, b) => (a.askedAt ?? 0) - (b.askedAt ?? 0));
    return { marks, waiting, asOf: 0 };
  };
  return {
    abortMain: async () => void aborted.push("main"),
    compact: compaction.compact,
    abortCompaction: compaction.abortCompaction,
    clearMain: async (input: { requestId: string }) => {
      cleared.push(input);
      return { result: "queued" as const, at: 5_000 };
    },
    read: async (query: { kind: string; ticketId?: string; conversation?: unknown; limit?: number; cursor?: string; where?: { status?: string[] } }) => {
      if (query.kind === "health") return fixture.health ?? [];
      // As the core pages: the `status` filter, newest activity first, `limit` of them after the cursor, and the counts
      // per status of every Ticket.
      if (query.kind === "tickets") {
        const matching = tickets.filter((ticket) => query.where?.status?.includes(ticket.status) ?? true).sort((a, b) => b.updatedAt - a.updatedAt || b.ticketId.localeCompare(a.ticketId));
        const start = query.cursor === undefined ? 0 : matching.findIndex((ticket) => cursorOf(ticket) === query.cursor) + 1;
        const items = matching.slice(start, start + (query.limit ?? 10));
        const counts: Record<string, number> = {};
        for (const ticket of tickets) counts[ticket.status] = (counts[ticket.status] ?? 0) + 1;
        const next = start + items.length < matching.length ? cursorOf(items.at(-1)!) : undefined;
        return { items, total: matching.length, counts, asOf: 0, ...(next === undefined ? {} : { next }) };
      }
      if (query.kind === "ticket") {
        // A delivery is addressed to the Ticket's start Thread, so a Ticket the page can write to has one; the source
        // that started it decides where Main answers a message about it.
        const ticket = tickets.find((each) => each.ticketId === query.ticketId);
        return ticket && { ...ticket, startThread: `${ticket.source ?? "user"}:t-${ticket.ticketId}`, start: { source: { entry: ticket.source ?? "user" } } };
      }
      if (query.kind === "agent") return undefined;
      if (query.kind === "compaction") return compaction.status();
      if (query.kind === "inbox") return snapshot();
      return undefined;
    },
    // Only final Reports can be marked; questions are independent Inbox items.
    inbox: async (action: FakeInboxAction) => {
      const ticket = tickets.find((each) => each.ticketId === action.ticketId);
      if (ticket === undefined && action.ticketId !== "main") throw new CoreError("unknown_ticket", `inbox: no Ticket ${action.ticketId}`);
      if (action.kind === "question-seen") reads.add(JSON.stringify([action.ticketId, action.questionId]));
      const latest = ticket?.latestReport;
      const report = latest !== undefined && RESULT_STATES[latest.state] ? latest : undefined;
      const mark = (marks[action.ticketId] ??= { seen: null, handled: null, aside: [] });
      const ref = report === undefined ? undefined : { ...(report.seq === undefined ? {} : { seq: report.seq }), receivedAt: report.receivedAt };
      const current = action.kind === "seen" || action.kind === "handle" ? report !== undefined && (action.report === undefined || sameRef(action.report, ref!)) : false;
      if (current && report !== undefined && ref !== undefined) {
        mark.seen = ref;
        if (action.kind === "handle") mark.handled = { ...ref, state: report.state, text: report.text, at: 1, how: action.how };
      }
      if (action.kind === "unhandle") mark.handled = null;
      if (action.kind === "unread") {
        mark.seen = null;
        if (mark.handled?.how === "read") mark.handled = null;
      }
      if (action.kind === "aside" && !mark.aside.includes(action.questionId)) mark.aside.push(action.questionId);
      if (action.kind === "unaside") mark.aside = mark.aside.filter((id) => id !== action.questionId);
      // As the core does: the whole map, and the one mark this write left for a page that asked with `?mark=1`.
      return { ...snapshot(), changed: marks[action.ticketId] === undefined ? null : { ticketId: action.ticketId, mark: marks[action.ticketId] } };
    },
    // The core's answers: an open Ticket stops, a Stopped one is already stopped, any other ended one is left as it is.
    stop: async (input: { ticketId: string }) => {
      stopped.push(input.ticketId);
      const ticket = tickets.find((each) => each.ticketId === input.ticketId);
      if (ticket === undefined) throw new CoreError("unknown_ticket", `stop: no Ticket ${input.ticketId}`);
      if (ticket.status === "stopped") return { result: "already_stopped", ticketId: ticket.ticketId };
      if (ticket.status === "completed" || ticket.status === "dropped") return { result: "already_ended", ticketId: ticket.ticketId, status: ticket.status };
      ticket.status = "stopped";
      return { result: "stopped", ticketId: ticket.ticketId };
    },
    lookupReport: async ({ ticketId, seq }: { ticketId: string; seq: number }) => {
      const entry = fixture.entries.main?.findLast((item) => item.kind === "report" && item.report?.ticketId === ticketId && item.report.seq === seq);
      if (entry) return { result: "found", id: entry.id, at: entry.at, report: entry.report };
      const latest = tickets.find((ticket) => ticket.ticketId === ticketId)?.latestReport;
      return { result: latest?.seq === seq ? "queued" : "missing" };
    },
    // Newest last, `limit` from the end, `before` an entry id: the core's own paging, enough for the page's reads.
    entries: async (input: { conversation: unknown; before?: string; limit?: number }) => {
      const all = fixture.entries[keyOf(input.conversation)] ?? [];
      const end = input.before === undefined ? all.length : all.findIndex((entry) => entry.id === input.before);
      const start = Math.max(0, end - (input.limit ?? 50));
      return { items: all.slice(start, end), next: start > 0 ? all[start]!.id : undefined };
    },
    // A follow hears what `push` and `partial` hand it, until it stops or `dropFollows` ends it.
    watchEntries: async (input: { conversation: unknown }, listener: Listener["listener"], partial: Listener["partial"], blocks: Listener["blocks"], activity: Listener["activity"]) => {
      const { promise: closed, resolve: end } = Promise.withResolvers<void>();
      const watch: Listener = { key: keyOf(input.conversation), listener, ...(partial === undefined ? {} : { partial }), ...(blocks === undefined ? {} : { blocks }), ...(activity === undefined ? {} : { activity }), end };
      activity?.(fixture.activity?.[watch.key]);
      listeners.add(watch);
      // The host buffers entries until the stream is open (stream.ts), so handing them here cannot outrun the page.
      const waiting = backlog.get(watch.key);
      if (waiting !== undefined) {
        backlog.delete(watch.key);
        watch.listener(waiting);
      }
      return { stop: async () => void listeners.delete(watch), closed };
    },
    // The host hands both a message to Main and a delivery to a Ticket to `receive`; a delivery names its Ticket. As the
    // core does, a delivery resumes a Completed or Dropped Ticket and is refused by a Stopped one. An answer is deduped
    // by its trigger id, so a retry after a lost response returns the recorded one; `loseNext` records it and still fails
    // the response, which is what a lost answer looks like to the page.
    receive: async (input: unknown, options?: { deliverTo?: string; answers?: readonly string[]; mainQuestionId?: string; mainOptionKey?: string }) => {
      // A message waits at the gate whether it is for Main or for a Ticket's Executor; an answer never does, so a card's
      // retry is not held by a test watching a send.
      if (options?.answers === undefined) await gate.wait();
      const ticket = options?.deliverTo === undefined ? undefined : tickets.find((each) => each.ticketId === options.deliverTo);
      if (ticket?.status === "stopped") throw new CoreError("ticket_stopped", `receive: Ticket ${ticket.ticketId} was stopped and never resumes`);
      const answerIds = options?.answers;
      const triggerId = answerIds !== undefined ? ((input as { readonly triggerId?: string }).triggerId ?? "") : "";
      const duplicate = answerIds !== undefined && answerFault.seen.has(triggerId);
      const route = options?.deliverTo === undefined ? "say" : answerIds === undefined ? "deliver" : "answer";
      if (answerIds !== undefined && answerFault.next) {
        answerFault.next = false;
        // The request reached the page's log but the core never took it; a later send is a fresh submission.
        sent.push({ route, body: { trigger: input, answers: answerIds, failed: true } });
        throw new CoreError("unavailable", "answer: the core is not answering");
      }
      const message = options?.mainQuestionId ? { ...input as object, mainQuestionId: options.mainQuestionId, mainOptionKey: options.mainOptionKey } : input;
      sent.push({ route, body: answerIds === undefined ? message : { trigger: input, answers: answerIds, ...(duplicate ? { duplicate: true } : {}) } });
      if (ticket === undefined) return { result: "accepted" };
      if (answerIds !== undefined && !duplicate) {
        if (triggerId !== "") answerFault.seen.add(triggerId);
        ticket.questions = ticket.questions?.filter((question) => question.id === undefined || !answerIds.includes(question.id));
        if (ticket.status === "blocked" || ticket.status === "attention") ticket.status = "working";
      }
      if (answerIds !== undefined && answerFault.lose) {
        answerFault.lose = false;
        throw new CoreError("unavailable", "answer: the response was lost");
      }
      const resumed = ticket.status === "completed" || ticket.status === "dropped";
      if (resumed) ticket.status = "working";
      return {
        result: duplicate ? "duplicate" : "accepted",
        delivery: resumed ? "resumed" : "delivered",
        ...(answerIds === undefined ? {} : { answered: [...answerIds] }),
      };
    },
    jobs: async () => [],
  } as unknown as ConsoleCore;
}

/**
 * The picture processor a running host builds: message image intake is the host's own work, so the console's page reaches
 * it only when the fixture can prepare a picture too. Built once per process, as the host builds it once.
 */
let pictures: ReturnType<typeof createNodePiImages> | undefined;
function preparedPictures(): ReturnType<typeof createNodePiImages> {
  pictures ??= createNodePiImages();
  return pictures;
}

const noModels = (): Models => ({ getAvailable: async () => [], getModel: () => undefined }) as unknown as Models;

export async function startConsole(fixture: ConsoleFixture, staticDir?: string): Promise<ConsoleServer> {
  const sent: ConsoleServer["sent"] = [];
  const stopped: string[] = [];
  const compacted: unknown[] = [];
  const listeners = new Set<Listener>();
  // Entries no follow has taken yet: the core keeps them in its transcript, so the next follow of that conversation is
  // handed them once.
  const backlog = new Map<string, FakeEntry[]>();
  const tickets: CoreTicket[] = fixture.tickets.map((ticket, index) => ({ ...ticket, displayId: ticket.displayId ?? `T-${index + 1}` }));
  const compaction = fakeCompaction(compacted);
  const cleared: unknown[] = [];
  const aborted: string[] = [];
  const marks: Record<string, FakeMark> = Object.fromEntries(
    Object.entries(fixture.inbox ?? {}).map(([ticketId, mark]) => [ticketId, { seen: null, handled: null, aside: [], ...mark }]),
  );
  const gate = sayGate();
  // The next answer request fails before recording, or records and loses its response; the card must retry the same id.
  const answerFault = { next: false, lose: false, seen: new Set<string>() };
  // The update check's one fact: what the next GET /api/update answers. A test changes it as a pull or a fetch would.
  let updateState = fixture.update;
  const activities: Record<string, ConversationActivity> = { ...fixture.activity };
  let catalogs = fixture.catalogs;
  const mainQuestions = new Map<string, NonNullable<FakeEntry["question"]>>();
  const updateQuestions = (entries: readonly FakeEntry[]) => {
    for (const { question } of entries) {
      if (question?.event === "asked") mainQuestions.set(question.id, question);
      if (question?.event === "closed") mainQuestions.delete(question.id);
    }
  };
  updateQuestions(fixture.entries.main ?? []);
  const core = fakeCore({ ...fixture, activity: activities }, tickets, sent, stopped, listeners, backlog, compaction, cleared, aborted, marks, mainQuestions, gate, answerFault);
  let mode: "queue" | "steer" = "queue";
  const inputRow = () => ({ mode, source: "settings" as const, path: "config.json", inEffect: true });
  const server: HostServer = await startHostServer({
    input: {
      list: async () => inputRow(),
      async set(next) {
        mode = next;
        return { row: inputRow(), applied: "live" };
      },
    },
    core: () => core,
    models: noModels,
    // The console's picture intake is the host's own work: a pasted image reaches Main only when the host can prepare it,
    // so a fixture that pastes one asks for the processor every other fixture never pays for.
    ...(fixture.images === true ? { images: await preparedPictures() } : {}),
    identity: { instance: "console-test", home: "~", defaultHome: true },
    door: { kind: "loopback", port: 0 },
    staticDir: staticDir ?? await builtPage(),
    ...(fixture.usage ? { usage: fixture.usage } : {}),
    ...(fixture.ticketFileRoot === undefined ? {} : { ticketFileRoot: fixture.ticketFileRoot }),
    access: () => ({ state: "off", ...(catalogs === undefined ? {} : { catalogs }) }),
    // As the host's own route does when `update.check` is off: nothing was read, and the header draws no chip.
    update: async () => updateState ?? updateOff(),
  });
  // A push while nothing follows the conversation waits for the follow that opens next, and is handed over once.
  const push = (conversation: string, entries: readonly FakeEntry[]) => {
    if (conversation === "main") updateQuestions(entries);
    let handed = false;
    for (const each of listeners) {
      if (each.key !== conversation) continue;
      each.listener(entries);
      handed = true;
    }
    if (!handed) backlog.set(conversation, [...(backlog.get(conversation) ?? []), ...entries]);
  };
  // A page that asks for blocks (`blocks=1`) gets events; this fake maps the snapshot it is handed onto them, as a core
  // would, so the old and new frames both drive the same page stop.
  const partial = (conversation: string, value: PartialAnswer | null) => {
    for (const each of listeners) {
      if (each.key !== conversation) continue;
      if (each.partial !== undefined) {
        each.partial(value ?? undefined);
        continue;
      }
      if (each.blocks === undefined) continue;
      const events: BlockEvent[] = [];
      if (each.gen !== undefined && each.gen !== value?.gen) events.push({ type: "generation.end", conversation, gen: each.gen, entryIds: [] });
      each.gen = value?.gen;
      if (value !== null) {
        for (const block of value.blocks) {
          const id = `${value.gen}#${block.index}`;
          events.push({ type: "block.open", conversation, gen: value.gen, id, index: block.index, kind: block.kind, at: value.since });
          if (block.text !== "") events.push({ type: "block.delta", conversation, gen: value.gen, id, text: block.text });
          if (block.closed) events.push({ type: "block.close", conversation, gen: value.gen, id });
        }
      }
      each.blocks(events);
    }
  };
  const update = (ticketId: string, change: Partial<FakeTicket>) => {
    const ticket = tickets.find((each) => each.ticketId === ticketId);
    if (ticket === undefined) throw new Error(`update: no Ticket ${ticketId}`);
    Object.assign(ticket, change);
  };
  const dropFollows = () => {
    for (const each of [...listeners]) {
      listeners.delete(each);
      each.end();
    }
  };
  return {
    url: `http://127.0.0.1:${server.port}/`,
    sent,
    stopped,
    aborted,
    compacted,
    cleared,
    compaction: { hold: compaction.hold, release: compaction.release },
    push,
    partial,
    setCatalogs(next) {
      catalogs = next;
    },
    activity(conversation, activity) {
      if (activity === undefined) delete activities[conversation];
      else activities[conversation] = activity;
      for (const watch of listeners) if (watch.key === conversation) watch.activity?.(activity);
    },
    get follows() {
      return [...listeners].map((each) => ({ conversation: each.key, blocks: each.blocks !== undefined }));
    },
    update,
    setUpdate: (state) => {
      updateState = state;
    },
    dropFollows,
    say: { hold: gate.hold, release: gate.release },
    answer: { failNext: () => void (answerFault.next = true), loseNext: () => void (answerFault.lose = true) },
    close: () => server.close(),
  };
}

/**
 * The installed Chrome first (present on a developer's machine and on the CI runners, no download), else the Chromium
 * Playwright manages. A machine with neither fails here, by name, rather than skipping the check.
 */
export async function launchBrowser(options: { classicScrollbars?: boolean } = {}): Promise<Browser> {
  // Headless Chrome hides scrollbars; a desktop with a mouse draws them and they take width. Chrome 158 also draws
  // overlay scrollbars, which take none, so that feature is off too: the test that asks for classic scrollbars measures
  // a column narrowed by one.
  const launch = options.classicScrollbars ? { ignoreDefaultArgs: ["--hide-scrollbars"], args: ["--disable-features=OverlayScrollbar"] } : {};
  try {
    return await chromium.launch({ channel: "chrome", ...launch });
  } catch (chrome) {
    try {
      return await chromium.launch(launch);
    } catch {
      throw new Error(`no browser for the console tests: install Google Chrome, or run \`npx playwright-core install chromium\` (${(chrome as Error).message.split("\n")[0]})`);
    }
  }
}

export interface Viewport {
  readonly width: number;
  readonly height: number;
}
export const DESKTOP: Viewport = { width: 1280, height: 800 };
export const PHONE: Viewport = { width: 390, height: 844 };

// Every wait in these tests is for the page to draw what one local request returns; far longer means it never will.
const DRAW_TIMEOUT_MS = 10_000;

/**
 * A fresh page (its own storage) at `viewport`, opened on `url`, with the shell drawn. A script error fails it. `media`
 * sets the appearance and the motion preference the page reads from the system.
 */
export interface ConsoleOptions {
  readonly hasTouch?: boolean;
  readonly colorScheme?: "light" | "dark";
  readonly reducedMotion?: "reduce" | "no-preference";
  /**
   * What the browser already had stored when the page first loads (a saved tab layout, a width). It is written once,
   * before the page's own scripts run, and never again after a reload, so a test can start from an earlier visit.
   */
  readonly storage?: Readonly<Record<string, string>>;
}

export async function openConsole(
  browser: Browser,
  url: string,
  viewport: Viewport,
  options: ConsoleOptions = {},
): Promise<{ context: BrowserContext; page: Page }> {
  const { storage, ...media } = options;
  const context = await browser.newContext({ viewport, ...media });
  context.setDefaultTimeout(DRAW_TIMEOUT_MS);
  if (storage !== undefined) {
    await context.addInitScript((entries: Record<string, string>) => {
      if (sessionStorage.getItem("pivot-test-seeded") === "1") return;
      sessionStorage.setItem("pivot-test-seeded", "1");
      for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value);
    }, { ...storage });
  }
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    // The browser asks for /favicon.ico on its own; the page has none, and that 404 is not the page's error.
    if (message.type() === "error" && !message.location().url.endsWith("/favicon.ico")) errors.push(`${message.text()} (${message.location().url})`);
  });
  await page.goto(url);
  try {
    // The shell's tab bar is the one thing every state draws: a page can open on a new tab, or on a window whose
    // centre holds nothing, and still be ready.
    await page.waitForSelector("#app[data-shell] .tabbar", { state: "attached" });
  } catch (error) {
    await context.close();
    throw new Error(`the page did not draw a shell${errors.length > 0 ? `: ${errors.join("; ")}` : ""}`, { cause: error });
  }
  if (errors.length > 0) {
    await context.close();
    throw new Error(`the page reported errors: ${errors.join("; ")}`);
  }
  return { context, page };
}

/**
 * Moves an open tab into the other area through the tab's own menu, which is the keyboard path a person has: the tray of
 * commands (pin, place, the other area, close) that replaced the one fixed right sidebar.
 */
export async function moveTabToArea(page: Page, key: string, area: "center" | "right"): Promise<void> {
  const tab = page.locator(`.tab:has(> .tab-label[data-view="${key}"])`);
  await tab.locator("summary.tab-more").click();
  await tab.locator('[role="menuitem"]', { hasText: area === "right" ? "오른쪽으로 이동" : "가운데로 이동" }).click();
  await tab.locator("summary.tab-more").evaluate((node) => (node.parentElement as HTMLDetailsElement).removeAttribute("open"));
}

/** A saved layout that keeps Main in the right area, as a visit that moved it there leaves it. */
export const MAIN_IN_RIGHT: Readonly<Record<string, string>> = {
  "pivot.tab-layout": JSON.stringify({
    version: 1,
    areas: { center: { tabs: [], activeKey: undefined }, right: { tabs: ["#/main"], activeKey: "main" } },
    focusedArea: "center",
    rightCollapsed: false,
  }),
};
