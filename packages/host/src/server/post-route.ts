// The POST routes, as one table: each row's path pattern and the request it builds, in the order the parser tries them.
// The rows that carry an id in the path come before the plain ones, and the body's fields are read here rather than in
// the parser, so what a route accepts is what its row says.
import { INPUT_CHOICES, type InboxReportRef, type InputChoice, type InputMode } from "@pivot/core";
import { isEntryId } from "@pivot/extension-api";
import { INPUT_MODES, THINKING_LEVELS } from "../config.ts";
import type { ModelChoice } from "../config.ts";
import { ROLES, type Role } from "../panels/models-panel.ts";
import { requestIdPattern } from "../update/request.ts";
import type { UpdateAction } from "../panels/update-apply.ts";
import { SCOPES, type Scope } from "../panels/entries-panel.ts";
import { BOUNDS, boundedPathId, conversationOfString, imageFields, optionalTextField, pathId, RequestError, sayTextField, textField, type Args } from "./request-fields.ts";
import type { Request } from "./request-kind.ts";

// Six verbs, and the one regex above them is what allows only these. `mark=1` asks for the one mark the write leaves;
// a page that does not ask still gets the whole Inbox.
type InboxVerb = "seen" | "handle" | "unhandle" | "unread" | "question-seen" | "aside" | "unaside";

/** A body's `report`: the Report an Inbox write names, or `undefined` when the page named none (the undo case). */
function reportRefField(args: Args): InboxReportRef | undefined {
  const value = args.report;
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new RequestError("invalid_input", "report must be {seq?, receivedAt}");
  const { seq, receivedAt } = value as { readonly seq?: unknown; readonly receivedAt?: unknown };
  if (seq !== undefined && (typeof seq !== "number" || !Number.isInteger(seq) || seq < 0)) throw new RequestError("invalid_input", "report.seq must be a non-negative integer");
  if (typeof receivedAt !== "number" || !Number.isFinite(receivedAt) || receivedAt <= 0) throw new RequestError("invalid_input", "report.receivedAt must be a positive number");
  return { ...(seq === undefined ? {} : { seq }), receivedAt };
}

// Absent changes nothing, null clears it, an object names a model of Pi's registry.
function modelField(args: Args): ModelChoice | null | undefined {
  const value = args.model;
  if (value === undefined || value === null) return value;
  if (typeof value !== "object" || Array.isArray(value)) throw new RequestError("invalid_input", "model must be {provider, model} or null");
  const chosen = value as Args;
  return { provider: textField(chosen, "provider", BOUNDS.id), model: textField(chosen, "model", BOUNDS.id) };
}

function levelField(args: Args): (typeof THINKING_LEVELS)[number] | null | undefined {
  const value = args.thinkingLevel;
  if (value === undefined || value === null) return value;
  const level = THINKING_LEVELS.find((known) => known === value);
  if (level === undefined) throw new RequestError("invalid_input", `thinkingLevel must be one of ${THINKING_LEVELS.join(", ")}, or null`);
  return level;
}

// Either role's level may travel alone: keep the model the file holds under the settings lock.
function modelChange(body: Args): Request {
  const role = body.role;
  if (typeof role !== "string" || !(ROLES as readonly string[]).includes(role)) throw new RequestError("invalid_input", `role must be one of ${ROLES.join(", ")}`);
  const model = modelField(body);
  const thinkingLevel = levelField(body);
  if (model === null || (model === undefined && thinkingLevel === undefined)) {
    throw new RequestError("invalid_input", "model must name {provider, model}; a role's model is never cleared");
  }
  return { kind: "model", role: role as Role, ...(model === undefined ? {} : { model }), ...(thinkingLevel === undefined ? {} : { thinkingLevel }) };
}

/**
 * The `mode` a message route names: `queue` or `steer` for this one message, or `other` for the mode the settings file does
 * not use (the console's Option+Enter). Absent: the person's setting.
 */
function messageModeField(body: Args): InputChoice | undefined {
  const mode = body.mode;
  if (mode === undefined) return undefined;
  if (typeof mode !== "string" || !(INPUT_CHOICES as readonly string[]).includes(mode)) throw new RequestError("invalid_input", `mode must be one of ${INPUT_CHOICES.join(", ")}`);
  return mode as InputChoice;
}

/** The `mode` a POST /api/input names: one of the two modes the settings file accepts. */
function modeField(body: Args): InputMode {
  const mode = body.mode;
  if (typeof mode !== "string" || !(INPUT_MODES as readonly string[]).includes(mode)) throw new RequestError("invalid_input", `mode must be one of ${INPUT_MODES.join(", ")}`);
  return mode as InputMode;
}

// One question answered on the Interview card: its id and what the person chose or typed. The route hands them to the
// core as one delivery, so the ids close in the same commit and the Executor sees one message.
function answersField(args: Args): readonly { readonly questionId: string; readonly text: string }[] {
  const value = args.answers;
  if (!Array.isArray(value) || value.length === 0 || value.length > BOUNDS.answers) {
    throw new RequestError("invalid_input", `answers must be 1 to ${BOUNDS.answers} answers`);
  }
  return value.map((item) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) throw new RequestError("invalid_input", "an answer must be {questionId, text}");
    const answer = item as Args;
    return { questionId: textField(answer, "questionId", BOUNDS.id), text: textField(answer, "text", BOUNDS.text) };
  });
}

// The capture a matched row named. A row's own pattern carries it, so an absent one is a programming error in the table
// rather than anything a person's request can produce.
// The update chip's actions: `apply` pulls, installs and builds; `restart` activates what that prepared; `cancel` sets a
// prepared update aside. Nothing else is accepted, so a route can never start work an action did not name.
function updateActionField(args: Args): UpdateAction {
  if (args.action === "release-v1") return { kind: "release-v1", pin: textField(args, "pin", 512) };
  if (args.action === "check-dev") return { kind: "check-dev" };
  if (args.action === "dev-v2" || (args.action === "cancel" && args.requestId !== undefined)) {
    const requestId = textField(args, "requestId", BOUNDS.id);
    if (!requestIdPattern.test(requestId)) throw new RequestError("invalid_input", "invalid requestId");
    if (args.action === "cancel") return { kind: "cancel", requestId };
    const range = updateActionField({ ...args, action: "apply" });
    if (range.kind !== "apply" || !range.base || !range.target) throw new RequestError("invalid_input", "missing update range");
    return { kind: "dev-v2", requestId, base: range.base, target: range.target };
  }
  if (args.action === "apply") {
    if (args.base === undefined && args.target === undefined) return { kind: "apply" };
    const base = textField(args, "base", BOUNDS.id);
    const target = textField(args, "target", BOUNDS.id);
    const commit = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
    if (!commit.test(base) || !commit.test(target)) throw new RequestError("invalid_input", "base and target must be full commit IDs");
    return { kind: "apply", base, target };
  }
  if (args.action === "cancel") return { kind: "cancel" };
  if (args.action === "restart") {
    const when = args.when ?? "now";
    if (when !== "now" && when !== "after-work") throw new RequestError("invalid_input", 'when must be "now" or "after-work"');
    return { kind: "restart", when };
  }
  throw new RequestError("invalid_input", 'action must be "apply", "restart" or "cancel"');
}

function captured(match: RegExpExecArray, index: number): string {
  const value = match[index];
  if (value === undefined) throw new RequestError("internal", `the route ${match[0]} has no capture ${index}`);
  return value;
}

interface PostRoute {
  readonly pattern: RegExp;
  readonly build: (match: RegExpExecArray, query: URLSearchParams, body: Args) => Request;
}

const POST_ROUTES: readonly PostRoute[] = [
  { pattern: /^\/api\/extensions\/([a-z0-9-]+)\/settings$/, build: (m, _query, body) => ({ kind: "settings-write", entry: boundedPathId(captured(m, 1), "entry"), body }) },
  { pattern: /^\/api\/extensions\/([a-z0-9-]+)\/panels\/([\w-]+)\/(approve|request)$/, build: (m, _query, body) => ({
    kind: captured(m, 3) === "approve" ? "approve" : "request", entry: boundedPathId(captured(m, 1), "entry"), key: boundedPathId(captured(m, 2), "panel"), body,
  }) },
  {
    pattern: /^\/api\/inbox\/([^/]+)\/(seen|handle|unhandle|unread|question-seen|aside|unaside)$/,
    build: (match, query, body) => {
      const ticketId = boundedPathId(captured(match, 1), "Ticket");
      const report = reportRefField(body);
      const verb = captured(match, 2) as InboxVerb;
      const single = query.get("mark") === "1" ? { mark: true as const } : {};
      if (verb === "seen") return { kind: "inbox-write", action: { kind: "seen", ticketId, ...(report === undefined ? {} : { report }) }, ...single };
      if (verb === "handle") {
        const how = body.how ?? "explicit";
        if (how !== "read" && how !== "explicit" && how !== "reply") throw new RequestError("invalid_input", 'how must be "read", "explicit" or "reply"');
        return { kind: "inbox-write", action: { kind: "handle", ticketId, how, ...(report === undefined ? {} : { report }) }, ...single };
      }
      if (verb === "unhandle" || verb === "unread") return { kind: "inbox-write", action: { kind: verb, ticketId }, ...single };
      const questionId = textField(body, "questionId", BOUNDS.id);
      return { kind: "inbox-write", action: { kind: verb, ticketId, questionId }, ...single };
    },
  },
  {
    pattern: /^\/api\/entries\/([^/]+)$/,
    build: (match, _query, body) => {
      const id = pathId(captured(match, 1), "entry");
      if (id.length > BOUNDS.id) throw new RequestError("invalid_input", `the entry id must be at most ${BOUNDS.id} characters`);
      if (Object.keys(body).some((key) => !["enabled", "scope", "notify", "preferences"].includes(key))) throw new RequestError("invalid_input", "only enabled, scope, preferences and notify can be changed here");
      const enabled = body.enabled;
      if (enabled !== undefined && typeof enabled !== "boolean") throw new RequestError("invalid_input", "enabled must be true or false");
      const scope = body.scope;
      if (scope !== undefined && !(SCOPES as readonly unknown[]).includes(scope)) throw new RequestError("invalid_input", `scope must be one of ${SCOPES.join(", ")}`);
      const preferences = body.preferences;
      if (preferences !== undefined && (!preferences || typeof preferences !== "object" || Array.isArray(preferences))) throw new RequestError("invalid_input", "preferences must be an object");
      if (preferences === undefined && enabled === undefined && scope === undefined) throw new RequestError("invalid_input", "say enabled, scope or both");
      const notify = body.notify;
      if (notify !== undefined && (typeof notify !== "string" || !isEntryId(notify) || enabled !== true)) throw new RequestError("invalid_input", "notify requires an entry id and enabled true");
      return { kind: "entry", id, ...(preferences ? { preferences: preferences as Record<string, unknown> } : {}), ...(enabled === undefined ? {} : { enabled }), ...(scope === undefined ? {} : { scope: scope as Scope }), ...(notify === undefined ? {} : { notify }) };
    },
  },
  { pattern: /^\/api\/jobs\/([^/]+)\/kill$/, build: (match) => ({ kind: "kill-job", jobId: boundedPathId(captured(match, 1), "job") }) },
  { pattern: /^\/api\/receipts\/([^/]+)\/dismiss$/, build: (match) => ({ kind: "dismiss-receipt", messageId: boundedPathId(captured(match, 1), "Receipt") }) },
  { pattern: /^\/api\/tickets\/([^/]+)\/stop$/, build: (match) => ({ kind: "stop-ticket", ticketId: boundedPathId(captured(match, 1), "Ticket") }) },
  {
    pattern: /^\/api\/abort$/,
    build: (_match, _query, body) => {
      if (body.target !== "main") throw new RequestError("invalid_input", 'target must be "main"');
      return { kind: "abort", target: "main" };
    },
  },
  { pattern: /^\/api\/clear$/, build: (_match, _query, body) => ({ kind: "clear", requestId: textField(body, "requestId", BOUNDS.id) }) },
  // A person takes a message back before the conversation places it: nothing is run, nothing is hidden.
  {
    pattern: /^\/api\/withdraw$/,
    build: (_match, _query, body) => {
      const ticketId = optionalTextField(body, "ticketId", BOUNDS.id);
      return { kind: "withdraw", ...(ticketId === undefined ? {} : { ticketId }), clientMessageId: textField(body, "clientMessageId", BOUNDS.id) };
    },
  },
  {
    pattern: /^\/api\/say$/,
    build: (_match, _query, body) => {
      const images = imageFields(body);
      const mainQuestionId = optionalTextField(body, "mainQuestionId", BOUNDS.id);
      const mainOptionKey = optionalTextField(body, "mainOptionKey", BOUNDS.id);
      if (mainOptionKey !== undefined && !mainQuestionId) throw new RequestError("invalid_input", "an option needs a Main question");
      const ticketId = optionalTextField(body, "ticketId", BOUNDS.id);
      const report = reportRefField(body);
      const mode = messageModeField(body);
      if (mainQuestionId !== undefined && ticketId !== undefined) throw new RequestError("invalid_input", "a Main answer cannot target a Ticket");
      if (report !== undefined && ticketId === undefined) throw new RequestError("invalid_input", "report needs the ticketId it belongs to");
      return {
        kind: "say",
        ...(mainQuestionId === undefined ? {} : { mainQuestionId }),
        ...(mainOptionKey === undefined ? {} : { mainOptionKey }),
        text: sayTextField(body, images !== undefined),
        ...(images === undefined ? {} : { images }),
        clientMessageId: textField(body, "clientMessageId", BOUNDS.id),
        ...(ticketId === undefined ? {} : { ticketId }),
        ...(report === undefined ? {} : { report }),
        ...(mode === undefined ? {} : { mode }),
      };
    },
  },
  {
    pattern: /^\/api\/deliver$/,
    build: (_match, _query, body) => {
      const mode = messageModeField(body);
      return {
        kind: "deliver",
        ticketId: textField(body, "ticketId", BOUNDS.id),
        text: textField(body, "text", BOUNDS.text),
        clientMessageId: textField(body, "clientMessageId", BOUNDS.id),
        ...(mode === undefined ? {} : { mode }),
      };
    },
  },
  {
    pattern: /^\/api\/answer$/,
    build: (_match, _query, body) => {
      const mode = messageModeField(body);
      const seq = body.reportSeq;
      if (seq !== undefined && (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 1)) throw new RequestError("invalid_input", "reportSeq must be a positive integer");
      return {
        kind: "answer",
        ...(seq === undefined ? {} : { reportSeq: seq }),
        ticketId: textField(body, "ticketId", BOUNDS.id),
        answers: answersField(body),
        clientMessageId: textField(body, "clientMessageId", BOUNDS.id),
        ...(mode === undefined ? {} : { mode }),
      };
    },
  },
  {
    pattern: /^\/api\/agent$/,
    build: (_match, _query, body) => {
      const model = modelField(body);
      const thinkingLevel = levelField(body);
      return {
        kind: "configure",
        conversation: conversationOfString(typeof body.conversation === "string" ? body.conversation : undefined),
        ...(model === undefined ? {} : { model }),
        ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
      };
    },
  },
  // A role's model is the settings file's `models.main` / `models.executor`: the choice a restart reads back.
  { pattern: /^\/api\/models$/, build: (_match, _query, body) => modelChange(body) },
  // How a person's own message reaches a turn that is already going, written to the settings file's `input.mode`.
  { pattern: /^\/api\/input$/, build: (_match, _query, body) => ({ kind: "input-mode", mode: modeField(body) }) },
  // The update chip's own two steps: the pull with its install and page build, then the restart a person chooses.
  { pattern: /^\/api\/update$/, build: (_match, _query, body) => ({ kind: "update-write", action: updateActionField(body) }) },
];

/** The request a POST path names, or `undefined` when no row matches. */
export function postRoute(path: string, query: URLSearchParams, body: Args): Request | undefined {
  for (const route of POST_ROUTES) {
    const match = route.pattern.exec(path);
    if (match !== null) return route.build(match, query, body);
  }
  return undefined;
}
