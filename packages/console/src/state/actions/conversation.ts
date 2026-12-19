// What a person does in a conversation: send, load older entries, stop Main or a Ticket, pick where the composer sends,
// fold a row, and the little the page remembers about a part that went away (its reading position, its caret).

import { parseCommand } from "../commands.ts";
import { defaultLevel, toggleFold } from "../model.ts";
import { buildRows } from "../rows.ts";
import { conversationParam, MAIN, viewKey } from "../store.ts";
import { stateLabel } from "../tools.ts";
import { type Attachment, MESSAGE_MAX_BASE64 } from "../attachments.ts";
import { withPastes } from "../pastes.ts";
import type { Caret, Entry, InboxReportRef, MessageChoice, MessageMode, Page, PendingInput, ScrollPosition, View } from "../types.ts";
import { addEntries, followOne, tookWords } from "./follow.ts";
import { announce } from "./connection.ts";
import { message, setError, type Context } from "./context.ts";
import { refreshAccess, refreshTickets } from "./lists.ts";
import { createReportCache } from "../report-cache.ts";
import { reportEntryOf } from "../inbox.ts";
import { holdAnsweredReport } from "./frame.ts";
import { replyHandled } from "./inbox.ts";
import { clearAttachments, attachmentsOf, encodedSize } from "./attachments.ts";
import { clearPastes, pastesOf } from "./pastes.ts";
import { draftKey } from "./saved.ts";
import { conversationIn, destinationOf, entriesOfView, reportRefOf, targetOf } from "./selectors.ts";

// At most this many manual expansions are remembered; the oldest go first, so a long session cannot grow without end.
const OVERRIDE_MAX = 200;

function remember<T>(map: Map<string, T>, key: string, value: T | undefined): void {
  map.delete(key);
  if (value !== undefined) map.set(key, value);
  while (map.size > OVERRIDE_MAX) map.delete(map.keys().next().value as string);
}


/** Match the bytes and order Main receives without copying multi-megabyte images into tab storage. */
async function imageFingerprint(images: readonly Attachment[]): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(images.map(({ mimeType, data }) => [mimeType, data])));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

/** Where one composer message goes: the Ticket's Executor, or Main, about the Report the document shows when it shows one. */
type Destination = { readonly executor: true } | { readonly executor: false; readonly mainQuestionId?: string; readonly mainOptionKey?: string; readonly report: InboxReportRef | undefined };

/**
 * Posts `body` to the Ticket's Executor or to Main; true when the core reopened an ended Ticket (GLOSSARY: Resume). A
 * message to Main from a Ticket or one of its Reports names that Ticket, and one from a Report's document names that
 * Report too, so Main reads which of the Ticket's Reports it follows up.
 */
async function post(
  ctx: Context,
  view: View,
  body: string,
  clientMessageId: string,
  to: Destination,
  images: readonly Attachment[],
  mode: MessageChoice | undefined,
): Promise<{ readonly resumed: boolean; readonly accepted: boolean; readonly inputMode?: MessageMode }> {
  const choice = mode === undefined ? {} : { mode };
  if (!to.executor) {
    const about = view.kind === "ticket" ? view.id : view.kind === "report" ? view.ticketId : undefined;
    const report = about === undefined ? undefined : to.report;
    const request = {
      text: body,
      clientMessageId,
      ...(to.mainQuestionId === undefined ? {} : { mainQuestionId: to.mainQuestionId }),
      ...(to.mainOptionKey === undefined ? {} : { mainOptionKey: to.mainOptionKey }),
      ...choice,
      ...(images.length === 0 ? {} : { images: images.map((image) => ({ data: image.data, mimeType: image.mimeType })) }),
      ...(about === undefined ? {} : { ticketId: about }),
      ...(report === undefined ? {} : { report }),
    };
    // A long log can use more than the space reserved for text. Base64 itself needs no JSON escaping.
    if (request.images) {
      const envelope = { ...request, images: request.images.map(({ mimeType }) => ({ mimeType, data: "" })) };
      const bytes = new TextEncoder().encode(JSON.stringify(envelope)).length + encodedSize(images);
      if (bytes > 12 * 1024 * 1024) throw new Error("이미지와 텍스트 합계가 12MiB를 넘습니다. 메시지를 나눠 주세요");
    }
    const answered = await ctx.client.post<{ result?: string; inputMode?: MessageMode } | undefined>("/api/say", request);
    return { resumed: false, accepted: answered?.result !== "duplicate", ...(answered?.inputMode === undefined ? {} : { inputMode: answered.inputMode }) };
  }
  const delivered = await ctx.client.post<{ result?: string; delivery?: string; inputMode?: MessageMode } | undefined>("/api/deliver", {
    ticketId: view.kind === "ticket" ? view.id : undefined,
    text: body,
    clientMessageId,
    ...choice,
  });
  return { resumed: delivered?.delivery === "resumed", accepted: delivered?.result !== "duplicate", ...(delivered?.inputMode === undefined ? {} : { inputMode: delivered.inputMode }) };
}

/**
 * Records that a message this page sent has not reached `destination`'s conversation yet. The conversation may have taken
 * it while the request was out (its entry streams from the same host), in which case `held` names nothing and no row is
 * added: a row added after its own entry arrived would never be cleared.
 */
function awaitPending(ctx: Context, destination: View, input: PendingInput, held: ReadonlySet<string>): void {
  const conversation = conversationIn(ctx.state, destination);
  if (tookWords(conversation, input, held)) return input.onTaken?.();
  conversation.pending = [...(conversation.pending ?? []).filter((each) => each.id !== input.id), input];
  // The final tab can close before placement. Keep its shared stream until placement or withdrawal.
  if (destination.kind === "ticket" && ctx.follows.has(viewKey(destination))) {
    const release = followOne(ctx, destination);
    const stop = ctx.store.on("conversation", () => {
      if (conversation.pending?.includes(input)) return;
      stop();
      release();
    });
  }
  ctx.store.emit("conversation", viewKey(destination));
}

/**
 * Runs a slash command typed in the composer of `view`: its lines go after the newest row, the draft empties as a sent
 * one does, and nothing reaches Main or the Executor. An unknown name stays in the draft with the composer's error.
 */
function command(ctx: Context, view: View, text: string, parsed: Exclude<ReturnType<typeof parseCommand>, { kind: "message" }>): boolean {
  if (parsed.kind === "unknown") {
    setError(ctx, view, `알 수 없는 명령입니다: /${parsed.name} (/help로 목록을 봅니다. 메시지로 보내려면 맨 앞에 공백을 넣으세요)`);
    return false;
  }
  // A command that acts on one view only says so before the draft is emptied, as an unknown name does.
  if (parsed.command.onlyIn !== undefined && view.kind !== parsed.command.onlyIn) {
    setError(ctx, view, `/${parsed.command.name}는 Main 보기에서만 쓸 수 있습니다`);
    return false;
  }
  setError(ctx, view, undefined);
  // The rows the same view draws, folded the same way: what a slash command placed after a row is found by that row's key.
  const after = buildRows(entriesOfView(ctx.state, view), { groups: view.kind === "main" }).rows.at(-1)?.key;
  if (ctx.drafts.getItem(draftKey(view)) === text) ctx.drafts.removeItem(draftKey(view));
  ctx.store.emit("sent", viewKey(view));
  echoCount += 1;
  void parsed.command.run(ctx, view, parsed.args, { id: `echo-${echoCount}`, after, typed: text.trim() });
  return true;
}

// Names the echoes; unique on the page, which is all they live on.
let echoCount = 0;

/**
 * Sends `text` from the composer of `view`: to the Ticket's Executor or to Main, as `targetOf` says. Once sent, the
 * stored draft is the one source every mounted composer reloads on `sent` (a shell swap may have replaced the one
 * that sent it), so the sent text leaves it, and only if nothing was typed since. A slash command runs instead.
 */
async function send(ctx: Context, view: View, text: string, options: { readonly mode?: MessageChoice; readonly reply?: boolean; readonly mainQuestionId?: string; readonly mainOptionKey?: string } = {}): Promise<boolean> {
  const { state, store, storage } = ctx;
  const key = viewKey(view);
  const body = text.trim();
  // A long paste is part of the message, though it never sat in the field: what was written, then what was pasted.
  const pastes = options.mainQuestionId ? [] : pastesOf(state, key);
  const sent = pastes.length === 0 ? body : withPastes(body, pastes);
  // A message that is only a paste is still a message; a command still needs text of its own to be read as one.
  if (sent.trim() === "" || state.sending.has(key)) return false;
  const parsed = parseCommand(text);
  if (!options.mainQuestionId && parsed.kind !== "message") return command(ctx, view, text, parsed);
  const reportRef = view.kind === "report" ? reportRefOf(state, view) : undefined;
  if (view.kind === "report" && reportRef === undefined) {
    setError(ctx, view, "Report를 불러온 뒤 보내 주세요");
    return false;
  }
  // A Ticket's Executor takes no pictures yet (`/api/deliver` has no field for them), so a message carrying one is refused
  // rather than sent without it: what the label in the text names must arrive with it. Refused before the send is recorded
  // as started, or the composer would stay read-only with no request out.
  const attached = options.mainQuestionId ? [] : attachmentsOf(state, key);
  const toExecutor = destinationOf(state, view).to === "ticket";
  if (toExecutor && attached.length > 0) {
    setError(ctx, view, "이미지는 Main에게 보내는 메시지에만 붙일 수 있습니다");
    return false;
  }
  if (encodedSize(attached) > MESSAGE_MAX_BASE64) {
    setError(ctx, view, "이미지 합계가 전송 한도를 넘습니다. 이미지를 줄여 주세요");
    return false;
  }
  state.sending.add(key);
  state.errors.delete(key);
  store.emit("composer", key);
  const destination = toExecutor ? view : MAIN;
  const conversation = conversationIn(state, destination);
  const sending = { kind: "sending", since: ctx.now() } as const;
  if (conversation.working?.id === undefined) conversation.working = sending;
  conversationIn(state, view).sentTo = destination;
  store.emit("conversation", key);
  if (key !== viewKey(destination)) store.emit("conversation", viewKey(destination));
  // The Report this message answers is fixed here too: opening another one while Main is busy must not move the reply.
  // A Report's own document answers that Report; a Main question card answers its record, never an older armed Report.
  const reply = toExecutor ? undefined : options.reply === false ? undefined : view.kind === "report" ? (reportRef === undefined ? undefined : { ticketId: view.ticketId, report: reportRef }) : state.replyTarget;
  // Each Main card owns a separate submission, even when its answer matches the ordinary draft.
  const retries = toExecutor ? storage : ctx.drafts;
  const retryKey = toExecutor ? `pivot.deliver.retry.${key}` : `pivot.say.retry.${JSON.stringify([key, options.mainQuestionId])}`;
  // Bridge a tab closing during the POST without opening history for an unwatched send.
  const release = toExecutor && ctx.follows.has(key) ? followOne(ctx, destination) : undefined;
  try {
    const pictures = attached.length === 0 ? undefined : await imageFingerprint(attached);
    const fingerprint = toExecutor ? sent : JSON.stringify([sent, options.mode, options.mainOptionKey, reportRef, pictures]);
    const previous = retries.getItem(retryKey);
    const separator = previous?.indexOf("\n") ?? -1;
    const clientMessageId = previous !== null && separator > 0 && previous.slice(separator + 1) === fingerprint
      ? previous.slice(0, separator)
      : ctx.randomId();
    const record = `${clientMessageId}\n${fingerprint}`;
    retries.setItem(retryKey, record);
    // The entries the page held when the request left: an entry newer than these that carries this message is its own.
    const held = new Set(conversation.entries.keys());
    const answered = await post(ctx, view, sent, clientMessageId, toExecutor ? { executor: true } : { executor: false, report: reportRef, ...(options.mainQuestionId && { mainQuestionId: options.mainQuestionId }), ...(options.mainOptionKey && { mainOptionKey: options.mainOptionKey }) }, attached, options.mode);
    const resumed = answered.resumed;
    // What this message is still waiting for: the row stays until the conversation takes its entry (`follow.ts`), so an
    // acknowledged-but-not-yet-read message says so, in the mode the host answered with.
    // A resumed Ticket starts an Assignment immediately. It has no waiting delivery to withdraw.
    const completeReply = () => {
      if (reply !== undefined) replyHandled(ctx, reply);
      if (view.kind === "report") holdAnsweredReport(ctx, view);
    };
    // Hosts supporting withdrawal return the effective mode. Keep the reply on its row until Main takes it.
    if (answered.accepted && !resumed) {
      if (answered.inputMode === undefined) completeReply();
      awaitPending(ctx, destination, {
        id: clientMessageId, text: sent, at: ctx.now(),
        ...(attached.length ? { images: attached } : {}),
        ...(answered.inputMode === undefined ? {} : { mode: answered.inputMode }),
        ...(answered.inputMode !== undefined && reply !== undefined ? { onTaken: completeReply } : {}),
      }, held);
    }
    // The pictures and pastes that went with the message leave the composer; one pasted while the request was out stays.
    clearAttachments(ctx, view, attached, text);
    clearPastes(ctx, key, pastes);
    if (conversation.working === sending) conversation.working = { kind: "waiting", since: sending.since };
    if (retries.getItem(retryKey) === record) retries.removeItem(retryKey);
    if (!options.mainQuestionId && attached.length === 0 && ctx.drafts.getItem(draftKey(view)) === text) ctx.drafts.removeItem(draftKey(view));
    // The conversation that was written to shows its newest entry, where the answer will land: a Report's follow-up
    // lands in Main, so both parts hear that this composer sent.
    store.emit("sent", key);
    if (view.kind === "report") store.emit("sent", viewKey(MAIN));
    announce(ctx, resumed ? "보냈고, 이 Ticket이 다시 열렸습니다" : toExecutor ? "이 Ticket의 Executor에게 보냈습니다" : view.kind === "report" ? "후속 요청 → Main · Report 참조 포함" : reply !== undefined ? "Main에게 보냈고, 이 보고는 처리됩니다" : "Main에게 보냈습니다");
    if (resumed) void refreshTickets(ctx);
    return true;
  } catch (error) {
    state.errors.set(key, message(error));
    if (conversation.working === sending) conversation.working = { kind: "error", name: message(error), since: ctx.now() };
    announce(ctx, `전송 실패: ${message(error)}`);
    return false;
  } finally {
    release?.();
    state.sending.delete(key);
    store.emit("composer", key);
    store.emit("conversation", viewKey(destination));
  }
}

async function loadOlder(ctx: Context, view: View): Promise<void> {
  if (view.kind === "all" || view.kind === "report" || view.kind === "jobs" || view.kind === "new") return;
  const conversation = conversationIn(ctx.state, view);
  if (conversation.exhausted) return;
  const before = conversation.oldest;
  const page = await ctx.client.request<Page<Entry>>(`/api/history?conversation=${encodeURIComponent(conversationParam(view))}${before === undefined ? "" : `&before=${encodeURIComponent(before)}`}`);
  // Only the answer that still owns the range it left from moves the cursor. A reconnect that backs off more entries than
  // it walks puts the cursor of that gap here meanwhile (follow.ts), and this page then lies below the gap: its cursor
  // would skip the entries no read reached, and at the beginning it would call a gapped conversation whole and hide Load
  // older for good. What the page did bring is history the page did not hold, so it is merged either way.
  if (conversation.oldest === before && !conversation.exhausted) {
    conversation.oldest = page.next;
    if (page.next === undefined) conversation.exhausted = true;
  }
  addEntries(ctx, view, page.items);
}

/**
 * Reads Main's history back page by page while `wanted()` holds, until `found()`: a Report's card can sit before the
 * window Main has read. It stops before Main's first read, at Main's first entry, and on a page that moved nothing,
 * which would otherwise ask for itself forever.
 */
async function readMainBack(ctx: Context, found: () => boolean, wanted: () => boolean): Promise<void> {
  while (wanted()) {
    const conversation = ctx.state.conversations.get(viewKey(MAIN));
    if (conversation === undefined || !conversation.loaded || conversation.exhausted || found()) return;
    const oldest = conversation.oldest;
    await loadOlder(ctx, MAIN);
    if (ctx.state.conversations.get(viewKey(MAIN))?.oldest === oldest) return;
  }
}

/** Only an older Host needs a history walk. Keep its pages out of the transcript and its cursors. */
async function legacyReport(ctx: Context, ticketId: string, seq: number, signal: AbortSignal): Promise<Entry> {
  let before: string | undefined;
  for (;;) {
    const cursor = before === undefined ? "" : `&before=${encodeURIComponent(before)}`;
    const page = await ctx.client.request<Page<Entry>>(`/api/history?conversation=main${cursor}`, { signal });
    const entry = reportEntryOf(page.items, { ticketId, seq, receivedAt: 0 });
    if (entry) return entry;
    if (!page.next || page.next === before) throw Object.assign(new Error("Missing Report"), { status: 404 });
    before = page.next;
  }
}

/** Share direct reads with Main's live entries for the lifetime of this Console. */
export function reportCache(ctx: Context) {
  return createReportCache({
    file: (id, path, signal) => ctx.client.request(`/api/tickets/${encodeURIComponent(id)}/file?path=${encodeURIComponent(path)}`, { signal }),
    async report(ticketId, seq, signal) {
      const url = `/api/tickets/${encodeURIComponent(ticketId)}/reports/${seq}`;
      for (let attempt = 0; ; attempt++) {
        signal.throwIfAborted();
        try {
          const reply = await ctx.client.request<Entry | { result: "queued"; retryAfterMs: number }>(url, { signal });
          if (!("result" in reply)) return reply;
          if (reply.result !== "queued" || attempt === 3) throw new Error("Report not placed yet");
          await new Promise((resolve) => setTimeout(resolve, reply.retryAfterMs));
        } catch (error) {
          if (error instanceof Error && "status" in error && error.status === 404 && error.message === "no such route") {
            if (!ctx.state.access) await refreshAccess(ctx);
            if (ctx.state.access && !ctx.state.access.reportLookup) return legacyReport(ctx, ticketId, seq, signal);
          }
          throw error;
        }
      }
    },
  });
}

/** Stops Main's own run; Main answers its waiting messages next. */
async function stopMain(ctx: Context): Promise<void> {
  try {
    await ctx.client.post("/api/abort", { target: "main" });
    announce(ctx, "Main의 실행을 멈췄습니다");
  } catch (error) {
    setError(ctx, MAIN, message(error));
  }
}

/**
 * Stops a Ticket for good (#152): the core's `stop`, as Main's stop_ticket calls it. The status line says what the
 * core answered, and the list is read again, so the view and the sidebar show the Ticket as it now is.
 */
async function stopTicket(ctx: Context, view: View & { kind: "ticket" }): Promise<void> {
  try {
    const result = await ctx.client.post<{ result: string; status: string }>(`/api/tickets/${encodeURIComponent(view.id)}/stop`, {});
    if (result.result === "stopped") announce(ctx, "Ticket을 중지했습니다");
    else if (result.result === "already_stopped") announce(ctx, "이미 중지된 Ticket입니다");
    else announce(ctx, `이미 끝난 Ticket이라 중지하지 않았습니다: ${stateLabel(result.status)}`);
  } catch (error) {
    setError(ctx, view, message(error));
  }
  await refreshTickets(ctx);
}

export function conversationActions(ctx: Context) {
  const { state, store } = ctx;
  return {
    send: (view: View, text: string, options?: { readonly mode?: MessageChoice; readonly reply?: boolean; readonly mainQuestionId?: string; readonly mainOptionKey?: string }) => send(ctx, view, text, options),
    loadOlder: (view: View) => loadOlder(ctx, view),
    readMainBack: (found: () => boolean, wanted: () => boolean) => readMainBack(ctx, found, wanted),
    stopMain: () => stopMain(ctx),
    stopTicket: (view: View & { kind: "ticket" }) => stopTicket(ctx, view),
    toggleTarget(view: View) {
      if (!destinationOf(state, view).switchable) return;
      state.targets.set(viewKey(view), targetOf(state, view) === "ticket" ? "main" : "ticket");
      store.emit("composer", viewKey(view));
    },
    draftOf: (view: View): string => ctx.drafts.getItem(draftKey(view)) ?? "",
    /** What a part found wrong with what it was handed, said under the composer: a paste it cannot take, a message it cannot
     * send. The next send clears it. */
    setComposerError: (view: View, text: string | undefined) => setError(ctx, view, text),
    setDraft(view: View, text: string) {
      const key = draftKey(view);
      const unsaved = state.unsavedDrafts.has(key);
      if (text === "") ctx.drafts.removeItem(key);
      else ctx.drafts.setItem(key, text);
      if (unsaved !== state.unsavedDrafts.has(key)) store.emit("composer", viewKey(view));
    },
  };
}

export function memoryActions({ state, store }: Context) {
  return {
    /** One row's own line opens it or shuts it. Landing on the default drops the override, so the policy governs it again. */
    toggleRow(view: View, rowKey: string, role: string | undefined, kind: string) {
      const key = `${viewKey(view)}:${rowKey}`;
      const level = kind === "report-group" || kind === "thought" ? kind : "steps";
      const base = defaultLevel(level, role);
      const next = toggleFold(state.rowOverrides.get(key) ?? base);
      remember(state.rowOverrides, key, next === base ? undefined : next);
      store.emit("rows", viewKey(view));
    },
    /** Opens one row and says nothing when it is open: two transcripts of the same view may both ask for one Report. */
    openRow(view: View, rowKey: string) {
      const key = `${viewKey(view)}:${rowKey}`;
      if (state.rowOverrides.get(key) === "lines") return;
      remember(state.rowOverrides, key, "lines");
      store.emit("rows", viewKey(view));
    },
    rememberCard: (view: View, itemId: string, open: boolean) => remember(state.cardOpen, `${viewKey(view)}:${itemId}`, open),
    rememberScroll: (view: View, position: ScrollPosition) => void state.scroll.set(viewKey(view), position),
    rememberCaret: (view: View, caret: Caret) => void state.caret.set(viewKey(view), caret),
  };
}
