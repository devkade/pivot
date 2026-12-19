import { clampThinkingLevel, getSupportedThinkingLevels, type Models } from "@earendil-works/pi-ai";
import type { ConsoleCore, ConversationRef, InputChoice } from "@pivot/core";
import { imageLimits, type ImageLimits, type ImageProcessor } from "@earendil-works/pi-durable/tools";
import { answerBatchText } from "@pivot/extension-api/surface";
import { decodeImageData, prepareImage, entryId, threadKey, type EntryId, type PublicReply, type WebhookRequest, type WebhookTrigger } from "@pivot/extension-api";
import type { createContributions } from "../panels/contributions.ts";
import { EntryChangeError, type EntriesPanel } from "../panels/entries-panel.ts";
import { InputChangeError, type InputPanel } from "../panels/input-panel.ts";
import { ModelChangeError, type ModelsPanel } from "../panels/models-panel.ts";
import type { UsagePanel } from "../panels/usage-panel.ts";
import type { UpdateAction, UpdateReply } from "../panels/update-apply.ts";
import { updateOff, type UpdateState } from "../panels/update-check.ts";
import type { CompactionRequest } from "./compaction-route.ts";
import { readMainFile, readTicketFile } from "./file-route.ts";
import { SOURCE_EXTENSION, SOURCE_HOME_THREAD } from "./source.ts";
import { BOUNDS, OPEN_STATUSES, RequestError, type Request } from "./request.ts";

// The operations, straight onto the core API: one function, one switch over Request.

export type Reply =
  | { readonly kind: "json"; readonly status: number; readonly body: unknown }
  | { readonly kind: "asset"; readonly name: string }
  // The shell opens the stream; `handle` decides nothing about SSE framing.
  | { readonly kind: "stream"; readonly conversation: ConversationRef; readonly after?: string; readonly blocks?: boolean };

export interface ServerIdentity {
  readonly instance: string;
  readonly home: string;
  readonly defaultHome: boolean;
}


export interface HandleDeps {
  readonly contributions?: ReturnType<typeof createContributions>;
  readonly images?: ImageProcessor;
  readonly imageLimits?: () => ImageLimits;
  readonly ticketFileRoot?: string;
  // Read at every request: Pivot reopens after a failed session, and the server outlives one open.
  readonly core: () => ConsoleCore | undefined;
  readonly models: () => Models;
  // What GET /api/access answers beside the identity: the door's own status (off, or the tailnet URL).
  readonly access: () => unknown;
  readonly identity: ServerIdentity;
  // Delivers a webhook route's Trigger under the entry the route is mounted on. Absent: that entry bound no trigger.
  readonly emit?: (entry: EntryId, trigger: WebhookTrigger) => Promise<void>;
  readonly now?: () => number;
  // The Extensions panel over the settings file. Absent: the routes answer `unavailable` (a test server, no file).
  readonly entries?: EntriesPanel;
  // The Models view over the same file (models-panel.ts). Absent: `/api/models` answers `unavailable`.
  readonly roles?: ModelsPanel;
  // The Input view over the same file (input-panel.ts). Absent: `/api/input` answers `unavailable`.
  readonly input?: InputPanel;
  readonly usage?: UsagePanel;
  // This tree's stand against its update channel (update-check.ts). Absent: the update check is off, and `/api/update`
  // answers `unavailable` so the console draws no chip at all.
  readonly update?: (requestId?: string) => Promise<UpdateState>;
  // What `POST /api/update` does: the apply behind the chip's button, then the restart a person chose (update-apply.ts).
  // Absent: the route answers `unavailable`, the way a host without the check answers the read.
  readonly updateAction?: (action: UpdateAction) => Promise<UpdateReply>;
}

/**
 * A message's own mode, as `receive` takes it: one field of the call, so every route that carries a person's words names it
 * the same way, and a route without one leaves the settings file's `input.mode` to decide.
 */
function modeOption(mode: InputChoice | undefined): { readonly inputMode?: InputChoice } {
  return mode === undefined ? {} : { inputMode: mode };
}

// What a Receipt closed through the HTTP API records as `dismissedBy`: the route admits only a person (AUTH).
const DISMISSED_BY = "a person through the HTTP API";

const json = (body: unknown, status = 200): Reply => ({ kind: "json", status, body });

function headersOf(request: Extract<Request, { kind: "webhook" }>): WebhookRequest {
  return { method: request.method, path: request.path, query: request.query, headers: request.headers, raw: request.raw };
}

// A `public` route is reachable from outside the tailnet, so its 2xx is only honest with a VerifiedSender. The type
// demands one; this is the runtime half, for a route built in JavaScript or cast past the type.
function publicReply(reply: PublicReply): Reply {
  if (reply.status < 300 && (reply as { verified?: unknown }).verified === undefined) {
    throw new RequestError("internal", "a public webhook route answered 2xx without verifying its sender");
  }
  return json(reply.body ?? null, reply.status);
}

type Need = () => ConsoleCore;

async function handleConfigure(request: Extract<Request, { kind: "configure" }>, deps: HandleDeps, need: Need): Promise<Reply> {
  const { conversation, model, thinkingLevel } = request;
  const core = need();
  const registry = deps.models();
  if (model !== undefined && model !== null && registry.getModel(model.provider, model.model) === undefined) {
    throw new RequestError("invalid_input", "model must name a provider and a model Pi's registry knows");
  }
  // What the request leaves in effect: its own model, else the one the conversation uses now. No model either way
  // leaves nothing to clamp to, and the level is stored as asked.
  let clamped = thinkingLevel;
  if (thinkingLevel !== undefined && thinkingLevel !== null) {
    const effective = model === undefined ? (await core.read({ kind: "agent", conversation }))?.model : (model ?? undefined);
    const supported = effective === undefined ? undefined : registry.getModel(effective.provider, effective.model);
    if (supported !== undefined) clamped = clampThinkingLevel(supported, thinkingLevel);
  }
  return json(
    await core.setAgent({
      conversation,
      ...(model === undefined ? {} : { model }),
      ...(clamped === undefined ? {} : { thinkingLevel: clamped }),
    }),
  );
}

// A conversation's size and running compactions, a compaction now, or a stop of one: straight onto the core.
async function handleCompaction(request: CompactionRequest, need: Need): Promise<Reply> {
  const { conversation } = request;
  if (request.kind === "compaction") return json((await need().read({ kind: "compaction", conversation })) ?? null);
  if (request.kind === "abort-compaction") return json(await need().abortCompaction({ conversation }));
  const { requestId, instructions } = request;
  return json(await need().compact({ conversation, requestId, ...(instructions === undefined ? {} : { instructions }) }));
}

// A person's message to Main. With a `ticketId`, it is about that Ticket: a Ticket the console started is answered in
// its own Thread, which Main already reads as that Ticket's. A Ticket another source started has its Thread on that
// source, where Main must not answer for the console, so the message goes to the console's home Thread and names the
// Ticket in its first line instead (#147: a Stopped Ticket's composer can only send to Main). A follow-up written in a
// Report's own document names that Report in its first line, in either Thread: the Ticket may have sent several.
async function handleSay(request: Extract<Request, { kind: "say" }>, deps: HandleDeps, need: Need, now: () => number): Promise<Reply> {
  const core = need();
  const source = { entry: entryId(SOURCE_EXTENSION) };
  const images = [];
  // A message this Source already received is answered from its record, so a retry is not prepared again: its images
  // are stored, and settings or limits tightened since then would otherwise refuse, as `invalid_input`, a message the
  // core had already accepted before `receive` could answer `duplicate` (#530).
  const alreadyRecorded = request.images !== undefined && (await core.read({ kind: "disposition", source, triggerId: request.clientMessageId })) !== undefined;
  if (request.images !== undefined && !alreadyRecorded) {
    const processor = deps.images;
    if (processor === undefined) throw new RequestError("invalid_input", "image input is disabled: executors.builtin.images must be enabled");
    const agent = await core.read({ kind: "agent", conversation: "main" });
    const model = agent?.model;
    const main = imageLimits(model === undefined ? undefined : deps.models().getModel(model.provider, model.model));
    const shared = deps.imageLimits?.() ?? main;
    const limits = { maxWidth: Math.min(main.maxWidth, shared.maxWidth), maxHeight: Math.min(main.maxHeight, shared.maxHeight), maxBytes: Math.min(main.maxBytes, shared.maxBytes) };
    for (const image of request.images) {
      const bytes = decodeImageData(image.data);
      if (bytes === undefined) throw new RequestError("invalid_input", "image data must be canonical base64");
      try { images.push(await prepareImage(bytes, processor, limits)); }
      catch (error) { throw new RequestError("invalid_input", error instanceof Error ? error.message : "image preparation failed"); }
    }
  }
  let thread: string = SOURCE_HOME_THREAD;
  let text = request.text;
  if (request.ticketId !== undefined) {
    const view = await core.read({ kind: "ticket", ticketId: request.ticketId });
    if (view === undefined) throw new RequestError("unknown_ticket", `no Ticket ${request.ticketId}`);
    const own = view.start.source.entry === SOURCE_EXTENSION;
    if (own) thread = view.startThread;
    const { report } = request;
    const which = report === undefined ? "" : `, Report ${report.seq === undefined ? `received ${new Date(report.receivedAt).toISOString()}` : `#${report.seq}`}`;
    if (!own || report !== undefined) text = `About Ticket ${request.ticketId}${which}:\n${text}`;
  }
  return json(
    await core.receive(
      {
        source,
        triggerId: request.clientMessageId,
        threadKeys: [threadKey(thread)],
        author: { id: SOURCE_EXTENSION },
        text,
        addressed: true,
        receivedAt: now(),
        raw: {},
        ...(images.length === 0 ? {} : { images }),
      },
      {
        ...modeOption(request.mode),
        ...(request.mainQuestionId === undefined ? {} : { mainQuestionId: request.mainQuestionId }),
        ...(request.mainOptionKey === undefined ? {} : { mainOptionKey: request.mainOptionKey }),
        ...(request.report && request.ticketId && { reply: { ticketId: request.ticketId, report: request.report } }),
      },
    ),
  );
}

// The user's own route into a Ticket's Executor: no Main turn in between. A Ticket the user did not start is still
// fair game: the Executor answers in the Ticket's own conversation, whatever Thread started it.
async function handleDeliver(request: Extract<Request, { kind: "deliver" }>, need: Need, now: () => number): Promise<Reply> {
  const core = need();
  const before = await core.read({ kind: "ticket", ticketId: request.ticketId });
  if (before === undefined) throw new RequestError("unknown_ticket", `no Ticket ${request.ticketId}`);
  const received = await core.receive(
    {
      source: { entry: entryId(SOURCE_EXTENSION) },
      triggerId: request.clientMessageId,
      threadKeys: [threadKey(before.startThread)],
      author: { id: SOURCE_EXTENSION },
      text: request.text,
      addressed: true,
      receivedAt: now(),
      raw: {},
    },
    { deliverTo: request.ticketId, ...modeOption(request.mode) },
  );
  const after = await core.read({ kind: "ticket", ticketId: request.ticketId });
  return json({ ...received, ticketId: request.ticketId, status: (after ?? before).status });
}

// A person's answer to an Interview card: the same hand-over as a delivery, with the answered question ids closed in
// its commit. The card's text is what the person chose or typed; the core names the questions the Executor should read.
async function handleAnswer(request: Extract<Request, { kind: "answer" }>, need: Need, now: () => number): Promise<Reply> {
  const core = need();
  const before = await core.read({ kind: "ticket", ticketId: request.ticketId });
  if (before === undefined) throw new RequestError("unknown_ticket", `no Ticket ${request.ticketId}`);
  const text = answerBatchText(request.answers.map(answer => answer.text));
  const received = await core.receive(
    {
      source: { entry: entryId(SOURCE_EXTENSION) },
      triggerId: request.clientMessageId,
      threadKeys: [threadKey(before.startThread)],
      author: { id: SOURCE_EXTENSION },
      text,
      addressed: true,
      receivedAt: now(),
      raw: {},
    },
    { deliverTo: request.ticketId, answers: request.answers.map((answer) => answer.questionId),
      ...(request.reportSeq === undefined ? {} : { answerReportSeq: request.reportSeq }), ...modeOption(request.mode) },
  );
  const after = await core.read({ kind: "ticket", ticketId: request.ticketId });
  return json({ ...received, ticketId: request.ticketId, status: (after ?? before).status });
}

async function handleAgents(request: Extract<Request, { kind: "agents" }>, deps: HandleDeps, need: Need): Promise<Reply> {
  const catalogue = {
    items: (await deps.models().getAvailable()).map((model) => ({
      provider: model.provider,
      model: model.id,
      contextWindow: model.contextWindow,
      thinkingLevels: getSupportedThinkingLevels(model),
      cost: { input: model.cost.input, output: model.cost.output },
    })),
  };
  // The socket asks for the catalogue alone; the page asks for one conversation's settings beside it, in one round trip.
  if (request.conversation === undefined) return json(catalogue);
  return json({ settings: (await need().read({ kind: "agent", conversation: request.conversation })) ?? null, catalogue });
}

async function handleWebhook(request: Extract<Request, { kind: "webhook" }>, deps: HandleDeps): Promise<Reply> {
  const { route, entry } = request;
  const emit = deps.emit;
  const call: WebhookRequest = {
    ...headersOf(request),
    ...(emit === undefined ? {} : { emit: (trigger: WebhookTrigger) => emit(entry, trigger) }),
  };
  if (route.trust === "door") {
    const reply = await route.handle(call);
    return json(reply.body ?? null, reply.status);
  }
  return publicReply(await route.handle(call));
}

function publicRow(row: Awaited<ReturnType<EntriesPanel["list"]>>[number]) {
  return /^(?:@[\w.-]+\/)?[\w.-]+$/.test(row.package) ? row : { ...row, package: row.id };
}

export async function handle(request: Request, deps: HandleDeps, person?: string): Promise<Reply> {
  const now = deps.now ?? Date.now;
  const need: Need = () => {
    const core = deps.core();
    if (core === undefined) throw new RequestError("unavailable", "Pivot is not open");
    return core;
  };

  switch (request.kind) {
    case "asset":
      return { kind: "asset", name: request.name };

    case "host-usage":
    case "model-usage": {
      if (!deps.usage) throw new RequestError("unavailable", "usage unavailable");
      try {
        return json(request.kind === "host-usage" ? await deps.usage.host() : await deps.usage.models(request.days));
      } catch {
        throw new RequestError("unavailable", "usage unavailable");
      }
    }
    case "intent-status":
    case "panel":
    case "approve":
    case "request": {
      if (!person || !deps.contributions) throw new RequestError("not_found", "unknown panel");
      try {
        return json(await deps.contributions(person, request));
      } catch (error) {
        if (error instanceof RequestError) throw error;
        throw new RequestError("unavailable", "panel unavailable");
      }
    }
    case "settings":
    case "settings-write": {
      if (!deps.entries?.settings) throw new RequestError("unavailable", "settings unavailable");
      try {
        return json(await deps.entries.settings(request.entry, request.kind === "settings" ? undefined : request.body));
      } catch (error) {
        const code = error instanceof EntryChangeError ? error.code : "invalid_input";
        throw new RequestError(code, code === "conflict" ? "read settings again" : "settings unavailable or invalid");
      }
    }
    case "entries": {
      if (deps.entries === undefined) throw new RequestError("unavailable", "this server has no settings file to show");
      try {
        return json({ items: (await deps.entries.list()).map(publicRow) });
      } catch {
        throw new RequestError("unavailable", "settings unavailable");
      }
    }

    case "entry": {
      if (deps.entries === undefined) throw new RequestError("unavailable", "this server has no settings file to change");
      try {
        const { id, kind: _kind, ...change } = request;
        const saved = await deps.entries.set(id, change);
        return json({ ...saved, entry: publicRow(saved.entry) });
      } catch (error) {
        throw new RequestError(error instanceof EntryChangeError ? error.code : "invalid_input", "extension change refused");
      }
    }

    case "access":
      return json({
        ...(deps.access() as object),
        reportLookup: true,
        identity: deps.identity,
        // Only an admitted person reads this, and the page needs it to tell a Ticket's file path in prose from any other
        // absolute path; the host still confines every read to the tree.
        ...(deps.ticketFileRoot === undefined ? {} : { workRoot: deps.ticketFileRoot }),
      });

    // Off is an answer, not a failure: a page that asks a host with the check switched off gets no chip and no error.
    case "update":
      return json(deps.update === undefined ? updateOff() : await deps.update(request.requestId));

    // The action answers at once and reports its progress through the read: an install and a page build take minutes, and a
    // request that waits on them would hold a browser open for all of it (update-apply.ts).
    case "update-write": {
      if (deps.updateAction === undefined) throw new RequestError("unavailable", "this host cannot apply an update");
      return json(await deps.updateAction(request.action));
    }

    case "health":
      return json({ entries: await need().read({ kind: "health" }) });

    case "inbox":
      return json(await need().read({ kind: "inbox" }));

    case "inbox-write": {
      const answer = await need().inbox(request.action);
      // A page that asked for `?mark=1` takes only the mark its own write left, so a 확인함's answer no longer grows with
      // the Inbox; every other caller, including an older page, still reads the whole map exactly as before. The mark is
      // the one the read that stamped this answer vouches for, which is also what a write that changed nothing answers:
      // the mark the Ticket has. A null there would erase a mark the page drew, making an already-read Report unread
      // again (#493). The write's own in-transaction mark is not used, since a second write may have committed since.
      const mark = answer.marks[request.action.ticketId] ?? null;
      return json(request.mark === true ? { mark, asOf: answer.asOf } : answer);
    }

    case "tickets": {
      const { status, cursor, limit } = request;
      return json(
        await need().read({
          kind: "tickets",
          ...(status === undefined ? {} : { where: { status: [...status] } }),
          ...(cursor === undefined ? {} : { cursor }),
          ...(limit === undefined ? {} : { limit }),
        }),
      );
    }

    case "report": {
      const result = await need().lookupReport({ ticketId: request.ticketId, seq: request.seq });
      if (result.result === "found") return json({ id: result.id, at: result.at, kind: "report", report: result.report });
      if (result.result === "queued") return json({ result: "queued", retryAfterMs: 500 }, 202);
      return json(result, result.result === "missing" ? 404 : 410);
    }
    case "ticket": {
      const view = await need().read({ kind: "ticket", ticketId: request.ticketId });
      if (view === undefined) throw new RequestError("unknown_ticket", "no such Ticket");
      return json(view);
    }

    case "main-file":
      if (deps.ticketFileRoot === undefined) throw new RequestError("unavailable", "this host has no ticket file root");
      return json(readMainFile(deps.ticketFileRoot, request.path));

    case "file":
      return json(await readTicketFile(need(), request.ticketId, request.path));

    case "tasks": {
      const { items, total, counts, asOf } = await need().read({ kind: "tickets", where: { status: [...OPEN_STATUSES] }, limit: BOUNDS.tickets });
      return json({ items, total, counts, asOf });
    }

    case "jobs":
      return json({ items: await need().jobs() });

    case "kill-job":
      await need().killJob({ jobId: request.jobId });
      return json({ ok: true });

    case "dismiss-receipt":
      return json(await need().dismissReceipt({ messageId: request.messageId, by: DISMISSED_BY }));

    case "abort":
      await need().abortMain();
      return json({ ok: true });

    case "clear":
      return json(await need().clearMain({ requestId: request.requestId }));

    case "withdraw":
      // The console's own Triggers only: the route a person's message came in on, by the id it was sent under.
      return json(
        await need().withdraw({
          conversation: request.ticketId === undefined ? "main" : { ticketId: request.ticketId },
          source: { entry: SOURCE_EXTENSION },
          triggerId: request.clientMessageId,
        }),
      );

    case "compaction":
    case "compact":
    case "abort-compaction":
      return handleCompaction(request, need);

    case "stop-ticket":
      return json(await need().stop({ ticketId: request.ticketId }));

    case "history": {
      const { conversation, before, limit } = request;
      return json(await need().entries({ conversation, ...(limit === undefined ? {} : { limit }), ...(before === undefined ? {} : { before }) }));
    }

    case "follow":
      return { kind: "stream", conversation: request.conversation, ...(request.after === undefined ? {} : { after: request.after }), ...(request.blocks === true ? { blocks: true } : {}) };

    case "agents":
      return handleAgents(request, deps, need);

    case "agent":
      return json((await need().read({ kind: "agent", conversation: request.conversation })) ?? null);

    // Main's and the Executor's model as the settings file holds them: the value every start applies.
    case "models": {
      if (deps.roles === undefined) throw new RequestError("unavailable", "this server has no settings file to show");
      return json({ roles: await deps.roles.list() });
    }

    case "model": {
      if (deps.roles === undefined) throw new RequestError("unavailable", "this server has no settings file to change");
      try {
        return json(await deps.roles.set(request.role, { ...(request.model === undefined ? {} : { model: request.model }), ...(request.thinkingLevel === undefined ? {} : { thinkingLevel: request.thinkingLevel }) }));
      } catch (error) {
        if (error instanceof ModelChangeError) throw new RequestError(error.code, error.message);
        throw error;
      }
    }

    // How a person's own message reaches a turn that is already going, as the settings file holds it.
    case "input": {
      if (deps.input === undefined) throw new RequestError("unavailable", "this server has no settings file to show");
      return json({ input: await deps.input.list() });
    }

    case "input-mode": {
      if (deps.input === undefined) throw new RequestError("unavailable", "this server has no settings file to change");
      try {
        return json(await deps.input.set(request.mode));
      } catch (error) {
        if (error instanceof InputChangeError) throw new RequestError(error.code, error.message);
        throw error;
      }
    }

    case "configure":
      return handleConfigure(request, deps, need);

    case "say":
      return handleSay(request, deps, need, now);

    case "deliver":
      return handleDeliver(request, need, now);

    case "answer":
      return handleAnswer(request, need, now);

    case "webhook":
      return handleWebhook(request, deps);
  }
}
